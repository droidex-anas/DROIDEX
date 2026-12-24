import type { ProjectView } from '@droidex/protocol';
import { projectToolLabel as labelFor } from '../features/projects/projectToolLabel';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeToolCall,
  isImageGenerationTool,
  isWebSearchTool,
  isWebFetchTool,
  toolArgString,
  toolArgStringArray,
  latestTodoSnapshot,
  activeTodoIndex,
  isChildSessionTool,
  toolMeta,
  CAT_LABEL,
  routineKind,
  summarizeRoutine,
  type TodoItem,
} from './tools';
import { splitToolName } from './toolNames';
import type { TranscriptEvent } from '@droidex/protocol';

function todoCall(id: string, toolArgs: unknown): TranscriptEvent {
  return {
    id,
    appSessionId: 'm',
    sourceSessionId: 'primary',
    role: 'primary',
    ts: 0,
    kind: 'tool_call',
    toolName: 'TodoWrite',
    toolArgs,
  } as TranscriptEvent;
}

// Tool rows name a Project's tasks by title; ids stay in the arguments the agents read.
const titled = (id: string, title: string) => ({
  id,
  title,
  workers: [],
  state: 'planned' as const,
});
const projectToolLabel = labelFor({
  tasks: [
    titled('T1', 'Add the sessions table'),
    titled('T2', 'Add auth tests'),
    titled('T3', 'Ship the auth flag'),
    titled('T4', 'Write the migration guide'),
  ],
} as unknown as ProjectView);

test('isWebSearchTool covers engine names, MCP prefixes, and web queries', () => {
  assert.equal(isWebSearchTool('brave_web_search'), true);
  assert.equal(isWebSearchTool('brave-web-search'), true);
  assert.equal(isWebSearchTool('mcp__tavily__tavily-search'), true);
  assert.equal(isWebSearchTool('google'), true);
  assert.equal(isWebSearchTool('web_query'), true);
  assert.equal(isWebSearchTool('websearch'), true);
  assert.equal(isWebSearchTool('WebSearch'), true);
  assert.equal(isWebSearchTool(undefined), false);
  // A plain local search stays false — no web/engine signal.
  assert.equal(isWebSearchTool('Search'), false);
  assert.equal(isWebSearchTool('Grep'), false);
  assert.equal(isWebSearchTool('search_files'), false);
});

test('isWebFetchTool covers separators, MCP prefixes, and url verbs, not browser automation', () => {
  assert.equal(isWebFetchTool('fetch_url'), true);
  assert.equal(isWebFetchTool('open_url'), true);
  assert.equal(isWebFetchTool('getURL'), true);
  assert.equal(isWebFetchTool('visit_site'), true);
  assert.equal(isWebFetchTool('loadWebPage'), true);
  assert.equal(isWebFetchTool('web_page'), true);
  assert.equal(isWebFetchTool('http_request'), true);
  assert.equal(isWebFetchTool('mcp__fetch__fetch'), true);
  assert.equal(isWebFetchTool('server___FetchUrl'), true);
  assert.equal(isWebFetchTool('WebFetch'), true);
  // No fetch/url signal → stays a generic tool line.
  assert.equal(isWebFetchTool(undefined), false);
  assert.equal(isWebFetchTool('WebSearch'), false);
  assert.equal(isWebFetchTool('web_search'), false);
  assert.equal(isWebFetchTool('Read'), false);
  assert.equal(isWebFetchTool('TodoWrite'), false);
  assert.equal(isWebFetchTool('mcp__figma__get_design'), false);
  // Browser-automation tools are never fetches.
  assert.equal(isWebFetchTool('droidex-browser___browser_open'), false);
  assert.equal(isWebFetchTool('browser_navigate'), false);
  assert.equal(isWebFetchTool('browser_click'), false);
});

test('toolArgString and toolArgStringArray read only string values', () => {
  assert.equal(toolArgString({ query: 'droidex' }, 'query'), 'droidex');
  assert.equal(toolArgString({ query: 1 }, 'query'), undefined);
  assert.equal(toolArgString({}, 'query'), undefined);
  assert.deepEqual(
    toolArgStringArray({ includeDomains: ['x.com', 1, 'y.com'] }, 'includeDomains'),
    ['x.com', 'y.com'],
  );
  assert.deepEqual(toolArgStringArray({}, 'includeDomains'), []);
});

test('latestTodoSnapshot returns the newest real TodoWrite list, honoring an emptied list and skipping partial calls', () => {
  const snapshot = latestTodoSnapshot([
    todoCall('a', { todos: '1. [pending] old' }),
    todoCall('b', { todos: '1. [completed] done\n2. [in_progress] now' }),
  ]);
  assert.equal(snapshot.foundPayload, true);
  assert.deepEqual(snapshot.todos, [
    { status: 'completed', text: 'done' },
    { status: 'in_progress', text: 'now' },
  ]);

  const emptied = latestTodoSnapshot([
    todoCall('a', { todos: '1. [pending] old' }),
    todoCall('b', { todos: '' }),
  ]);
  assert.deepEqual(emptied, { todos: [], foundPayload: true });

  const partial = latestTodoSnapshot([
    todoCall('a', { todos: '1. [pending] old' }),
    todoCall('b', {}),
  ]);
  assert.deepEqual(partial.todos, [{ status: 'pending', text: 'old' }]);

  assert.deepEqual(latestTodoSnapshot([]), { todos: [], foundPayload: false });
});

test('activeTodoIndex prefers the running step, then the next pending one', () => {
  const steps: TodoItem[] = [
    { status: 'completed', text: 'a' },
    { status: 'in_progress', text: 'b' },
    { status: 'pending', text: 'c' },
  ];
  assert.equal(activeTodoIndex(steps), 1);
  assert.equal(activeTodoIndex([steps[0], steps[2]]), 1);
  assert.equal(activeTodoIndex([steps[0]]), 0);
  assert.equal(activeTodoIndex([]), -1);
});

test('only a real spawn is labeled a child session', () => {
  // A spawn: the label the model chose travels through untouched.
  assert.equal(
    CAT_LABEL[toolMeta('Task', { subagent_type: 'my-custom-droid' }).cat],
    'Child session',
  );
  assert.ok(isChildSessionTool('Task', { subagent_type: 'my-custom-droid' }));

  // Inspecting or stopping an existing subagent is not a spawn, so it must not
  // read as "Child session <tool>" in the feed. DROIDEX has no card for these,
  // and the name alone says nothing about what they are polling, so they keep
  // their own name and the task they were given.
  for (const name of ['TaskOutput', 'TaskStop']) {
    assert.equal(toolMeta(name, { task_id: 'abc' }).cat, 'other');
    assert.equal(CAT_LABEL[toolMeta(name, { task_id: 'abc' }).cat], 'Tool');
    assert.ok(!isChildSessionTool(name, { task_id: 'abc' }));
  }
  const poll = describeToolCall('TaskOutput', { task_id: 'abc', block: true });
  assert.equal(poll.verb, 'Task output');
  assert.equal(poll.object, 'task id abc');
});

test('a tool with no card keeps its own name instead of borrowing a verb', () => {
  // "Searched" belongs to a codebase search; a tool that merely has "search" in
  // its name and a bare query is not one, so it says what it is.
  const search = describeToolCall('ToolSearch', { query: 'notebook jupyter', max_results: 5 });
  assert.equal(search.verb, 'Tool search');
  assert.equal(search.object, 'notebook jupyter');
  // A search that names its tools loads them, and says so by their own names.
  const loaded = describeToolCall('ToolSearch', { query: 'select:Read,Edit', max_results: 5 });
  assert.equal(loaded.verb, 'Loaded');
  assert.equal(loaded.object, 'Read, Edit');
  // A long load says how many, and from where, instead of a list cut short.
  const many = describeToolCall('ToolSearch', {
    query:
      'select:droidex-sessions___project_brief,droidex-sessions___todo_add,droidex-sessions___thread_spawn,droidex-sessions___thread_read',
  });
  assert.deepEqual([many.object, many.source], ['4 tools', 'DROIDEX']);
  // A real codebase search still reads as one: it carries a pattern.
  assert.equal(describeToolCall('Grep', { pattern: 'foo', path: 'src' }).verb, 'Searched');
  assert.equal(describeToolCall('Glob', { pattern: '**/*.ts' }).verb, 'Searched');
  // Nothing recognisable at all: the name, plus one argument, is the whole row.
  const monitor = describeToolCall('Monitor', { description: 'errors in deploy.log' });
  assert.equal(monitor.verb, 'Monitor');
  assert.equal(monitor.object, 'errors in deploy.log');
});

test('describeToolCall categorises a namespaced tool by its bare name and keeps its server', () => {
  // The app's own browser tools say what the agent did on the page.
  const open = describeToolCall('droidex-browser___browser_open', { url: 'https://a.dev' });
  assert.equal(open.verb, 'Opened');
  assert.equal(open.object, 'https://a.dev');
  assert.equal(open.source, 'Browser');
  const click = describeToolCall('mcp__droidex-browser__browser_click', { ref: 'e3' });
  assert.equal(click.liveVerb, 'Clicking');
  assert.equal(click.object, '');
  const read = describeToolCall('mcp__filesystem__read_file', { path: 'a.ts' });
  assert.equal(read.verb, 'Read');
  assert.equal(read.source, 'filesystem');
  const issue = describeToolCall('mcp__github__create_issue', { title: 'x' });
  assert.equal(issue.verb, 'Created');
  assert.equal(issue.source, 'github');
  const issues = describeToolCall('acme__tools___list_issues');
  assert.equal(issues.source, 'acme tools');
  assert.equal(issues.verb, 'Read');
  assert.deepEqual(splitToolName('acme__tools___list_issues'), {
    server: 'acme__tools',
    tool: 'list_issues',
  });
  assert.deepEqual(splitToolName('mcp__dev-tools__lookup___ticket'), {
    server: 'dev-tools',
    tool: 'lookup___ticket',
  });
});

test('DROIDEX MCP summaries use the call arguments and the operation', () => {
  const args = {
    prompt: 'Launch the current build in an isolated profile.',
    model: 'gpt-6.2-sol',
    harness: 'codex',
    title: 'Launch merged main for the user to see',
  };
  const spawn = 'mcp__droidex-sessions__session_start';
  const label = describeToolCall(spawn, args);
  assert.equal(
    `${label.verb} ${label.object}`,
    'Started a chat · Launch merged main for the user to see · codex gpt-6.2-sol',
  );
  assert.equal(label.liveVerb, 'Starting a chat');
  assert.equal(
    describeToolCall(spawn, args, { output: '{"delivery":"waiting"}' }).verb,
    'Queued a chat',
  );
  assert.equal(describeToolCall(spawn, args, { failed: true }).verb, "Didn't start a chat");
  assert.equal(
    describeToolCall('droidex-sessions-cc00cc00cc00_note_add', { text: 'Use origin/main' }).verb,
    'Added note',
  );
  assert.equal(
    describeToolCall('droidex-automations___automation_set_enabled', {
      id: 'daily',
      enabled: false,
    }).verb,
    'Paused automation',
  );
  const setEnabled = 'droidex_automations___automation_set_enabled';
  assert.equal(describeToolCall(setEnabled, { id: 'daily' }).liveVerb, 'Updating automation');
  assert.equal(
    describeToolCall(setEnabled, { id: 'daily', enabled: 'true' }, { failed: true }).verb,
    "Didn't update automation",
  );
  const update = 'droidex_automations___automation_update';
  assert.equal(describeToolCall(update, { title: 'Daily work' }).object, '· Daily work');
  assert.equal(describeToolCall(update, { title: ' ', id: 'daily' }).object, '· daily');
  const run = 'droidex_automations___automation_run_now';
  assert.equal(toolMeta(run, { id: 'daily' }).cat, 'other');
  assert.equal(
    describeToolCall(run, { id: 'daily' }, { output: '{"status":"queued"}' }).verb,
    'Queued automation',
  );
});

test('resolve_task labels the target task on success and refusal', () => {
  const args = { task: 'T2', summary: 'Tests pass' };
  const resolved = describeToolCall(
    'mcp__droidex-project__resolve_task',
    args,
    {},
    projectToolLabel,
  );
  assert.equal(`${resolved.verb} ${resolved.object}`, 'Marked Add auth tests done');
  const refused = describeToolCall(
    'droidex-project___resolve_task',
    args,
    { failed: true },
    projectToolLabel,
  );
  assert.equal(`${refused.verb} ${refused.object}`, "Didn't mark Add auth tests done");
});

test('the sidebar chat tools say what they did to which chat, under any harness prefix', () => {
  const read = JSON.stringify({ sessionId: 'a', title: 'Release notes', status: 'Recent' });
  for (const name of [
    'droidex-sessions___session_read',
    'mcp__droidex-sessions__session_read',
    'droidex-sessions-cc00cc00cc00_session_read',
  ]) {
    const label = describeToolCall(name, { sessionId: 'a' }, { output: read });
    assert.deepEqual(
      [label.verb, label.object, label.source],
      ['Read', 'Release notes', undefined],
    );
    assert.equal(toolMeta(name, { sessionId: 'a' }).cat, 'other');
  }
  const tool = (name: string, args: Record<string, unknown>, output?: string, failed = false) => {
    const label = describeToolCall(`droidex-sessions___${name}`, args, { output, failed });
    return `${label.verb} ${label.object}`.trim();
  };
  assert.equal(
    tool('session_start', { title: 'Write the changelog entry for 1.8', report_back: true }),
    'Started a chat · Write the changelog entry for 1.8 · reports here',
  );
  assert.equal(tool('session_list', {}), 'Listed chats');
  assert.equal(
    tool('session_read', { sessionId: 'a', wait_seconds: 30 }, read),
    'Waited on Release notes',
  );
  assert.equal(
    tool('session_send', { sessionId: 'a', text: 'Go' }, read),
    'Messaged Release notes',
  );
  assert.equal(
    tool('session_send', { sessionId: 'a', text: '', answers: ['JSON'] }, read),
    "Answered Release notes's question",
  );
  // A finished call is labelled by what it did, not by what it asked for.
  const sent = (delivery: string) =>
    JSON.stringify({ sessionId: 'a', title: 'Release notes', delivery });
  assert.equal(
    tool('session_send', { sessionId: 'a', text: '', answers: ['JSON'] }, sent('already-answered')),
    "Didn't answer Release notes's question",
  );
  assert.equal(
    tool('session_send', { sessionId: 'a', text: 'Go' }, sent('steered')),
    'Messaged Release notes',
  );
  assert.equal(
    tool('session_start', { title: 'Listing' }, sent('waiting')),
    'Queued a chat · Listing',
  );
  assert.equal(
    describeToolCall('droidex-sessions___session_send', {
      sessionId: 'a',
      text: '',
      answers: ['JSON'],
    }).liveVerb,
    'Answering',
  );
  assert.equal(tool('session_stop', { sessionId: 'a' }, read), 'Stopped Release notes');
  assert.equal(tool('check_limits', {}), 'Checked usage limits');
  // A refusal answers in words, so the row cannot name the chat.
  assert.equal(
    tool('session_send', { sessionId: 'a', text: 'Go' }, 'Chat a is waiting on the user.', true),
    "Didn't message a chat",
  );
  assert.equal(
    tool('session_start', { title: 'Listing' }, 'harness is required', true),
    "Didn't start a chat · Listing",
  );
});

test('a Project tool says what it did to the Project, under any harness prefix', () => {
  const tool = (name: string, args: Record<string, unknown>, output?: string, failed = false) => {
    const label = describeToolCall(name, args, { output, failed }, projectToolLabel);
    return `${label.verb} ${label.object}`.trim();
  };
  for (const name of [
    'droidex-project___update_plan',
    'mcp__droidex-project__update_plan',
    'droidex-project-cc00cc00cc00_update_plan',
  ]) {
    assert.equal(tool(name, { tasks: [] }), 'Updated the plan');
    assert.equal(toolMeta(name, {}).cat, 'other');
  }
  const project = (name: string) => `mcp__droidex-project__${name}`;
  const running = (name: string, args: Record<string, unknown>) => {
    const label = describeToolCall(project(name), args, {}, projectToolLabel);
    return `${label.liveVerb} ${label.object}`.trim();
  };

  // The lead's tools.
  assert.equal(
    tool(project('library_search'), { query: 'abcdefghijklmnopqrstuvwxyz' }),
    'Searched the Library for "abcdefghijklmnopqrstuvw…"',
  );
  assert.equal(
    tool(project('library_add'), { title: 'Release notes' }),
    'Saved "Release notes" to the Library',
  );
  assert.equal(running('library_add', { title: 'Draft' }), 'Saving "Draft" to the Library');
  assert.equal(
    tool(project('start_agent'), { task: 'T1' }, '{"task":"T1","state":"working"}'),
    'Started Add the sessions table',
  );
  assert.equal(
    tool(project('start_agent'), { task: 'T4' }, '{"task":"T4","state":"queued"}'),
    'Queued Write the migration guide',
  );
  assert.equal(
    tool(project('start_agent'), { task: 'T1' }, 'T1 is not in PLAN.md.', true),
    "Didn't start Add the sessions table",
  );
  assert.equal(tool(project('route'), { task: 'T2' }), 'Ranked harnesses for Add auth tests');
  assert.equal(running('route', { task: 'T2' }), 'Ranking harnesses for Add auth tests');
  assert.equal(tool(project('check_limits'), {}), 'Checked usage limits');
  assert.equal(
    tool(project('check_limits'), {}, 'Usage is unavailable.', true),
    "Didn't check usage limits",
  );
  assert.equal(
    tool(project('message_agent'), { task: 'T2', sender: 'user', text: 'Go' }),
    'Forwarded your message to Add auth tests',
  );
  assert.equal(
    tool(project('message_agent'), { task: 'T2', sender: 'lead', text: 'Go' }),
    'Messaged Add auth tests',
  );
  assert.equal(
    tool(project('answer_agent'), { task: 'T1', request_id: 'r', decision: 'allow' }),
    'Answered the permission request for Add the sessions table',
  );
  assert.equal(
    tool(project('answer_agent'), { task: 'T1', request_id: 'r', option: 'A' }, 'Gone.', true),
    "Didn't answer the question for Add the sessions table",
  );
  assert.equal(
    tool(project('interrupt_agent'), { task: 'T3', mode: 'turn', reason: 'x' }),
    'Interrupted Ship the auth flag',
  );
  assert.equal(
    tool(project('interrupt_agent'), { task: 'T3', mode: 'end', reason: 'x' }),
    'Ended Ship the auth flag',
  );
  assert.equal(tool(project('list_agents'), {}), 'Checked on the workers');
  assert.equal(
    tool(project('read_handoff'), { task: 'T1' }),
    'Read the handoff for Add the sessions table',
  );
  assert.equal(
    tool(project('remember'), { section: 'rules', text: 'x' }),
    'Updated project memory',
  );
  assert.equal(running('pr_status', { task: 'T1' }), 'Checking the PR for Add the sessions table');
  assert.equal(
    tool(project('pr_status'), { task: 'T1' }, '{"task":"T1","number":42}'),
    'Checked PR #42',
  );
  const at = '2026-12-13T15:40:00.000Z';
  assert.equal(
    tool(project('set_wake'), { kind: 'time', in_minutes: 30, note: 'x' }, JSON.stringify({ at })),
    `Set a wake for ${new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`,
  );
  assert.equal(
    tool(
      project('set_wake'),
      { kind: 'pull-request', task: 'T1', note: 'x' },
      JSON.stringify({ url: 'https://github.com/o/r/pull/7' }),
    ),
    'Watching PR #7 for checks and reviews',
  );
  assert.equal(
    tool(project('set_wake'), { kind: 'limit-reset', harness: 'claude', note: 'x' }),
    "Set a wake at Claude Code's reset",
  );
  assert.equal(
    tool(project('ask_user'), { question: 'Ship?', options: ['Yes', 'No'], task: 'T2' }),
    'Asked you about Add auth tests',
  );
  assert.equal(
    tool(project('ask_user'), { question: 'Ship?', options: ['Yes', 'No'] }),
    'Asked you a question',
  );
  assert.equal(tool(project('notify_user'), { kind: 'result', text: 'x' }), 'Posted a result');
  assert.equal(
    tool(project('notify_user'), { kind: 'blocker', text: 'x', task: 'T2' }),
    'Flagged a blocker on Add auth tests',
  );
  assert.equal(tool(project('notify_user'), { kind: 'summary', text: 'x' }), 'Posted the summary');
  assert.equal(
    tool(project('rescue'), { task: 'T1' }),
    'Started a rescue for Add the sessions table',
  );
  assert.equal(
    tool(project('move_task'), { task: 'T1', note: 'x' }),
    'Offered to move Add the sessions table',
  );

  // A rescue agent's tools.
  assert.equal(
    tool(project('read_transcript'), { offset: 0 }, '{"task":"T1","total_entries":3}'),
    'Read the transcript of Add the sessions table',
  );
  assert.equal(
    tool(
      project('report'),
      { status: 'stopped', message: 'T1 stopped' },
      '{"task":"T1","rescued":true,"handoff_path":"tasks/T1/workers/W1/HANDOFF.md"}',
    ),
    'Wrote a fresh handoff for Add the sessions table',
  );

  // A worker's tools.
  assert.equal(
    tool(project('report'), { status: 'working' }, '{"handoff_path":"tasks/T1/HANDOFF.md"}'),
    'Updated the handoff',
  );
  assert.equal(
    tool(project('report'), { status: 'done', message: 'T1 done: shipped' }),
    'Told the lead it is finished',
  );
  assert.equal(
    tool(
      project('report'),
      { status: 'stopped' },
      '{"handoff_path":"tasks/T1/workers/W1/HANDOFF.md"}',
    ),
    'Told the lead it stopped',
  );
  assert.equal(
    tool(project('report'), { status: 'done', message: 'T1 done' }, 'Bad handoff.', true),
    "Didn't tell the lead it is finished",
  );
  assert.equal(
    tool(project('ask'), { kind: 'choice', question: 'A or B?', options: [] }),
    'Asked the lead a question',
  );
  assert.equal(tool(project('ask_user'), {}, 'x', true), "Didn't ask you a question");
  assert.equal(tool(project('read_team'), { file: 'team' }), 'Read the team notes');
  assert.equal(tool(project('read_team'), { file: 'all' }), 'Read the team files');
  // A lead's arguments are model output: odd ones name the team files, never throw.
  for (const file of ['__proto__', 'toString', { toString: 1 }, 7])
    assert.equal(tool(project('read_team'), { file }), 'Read the team files');
  assert.equal(
    tool(project('write_note'), { title: 'Why the cache lives in the sidecar', text: 'x' }),
    'Added a note: Why the cache lives in\u2026',
  );
  // Another server's tool with the same name keeps its own label.
  assert.notEqual(tool('mcp__other__update_plan', {}), 'Updated the plan');
});

test('secrets, PR watches, gates and the Library read as what they did', () => {
  const tool = (name: string, args: Record<string, unknown>, output?: string, failed = false) => {
    const label = describeToolCall(name, args, { output, failed }, projectToolLabel);
    return `${label.verb} ${label.object}`.trim();
  };
  const chat = (name: string) => `mcp__droidex-sessions__${name}`;
  assert.equal(
    tool(chat('secret_request'), { name: 'GH_TOKEN', label: 'GitHub token', reason: 'push' }),
    'Asked you for GitHub token',
  );
  assert.equal(
    tool(chat('pr_watch_set'), { mode: 'fix', pr: 'https://github.com/o/r/pull/42' }),
    'Turned on Auto-fix for PR #42',
  );
  assert.equal(
    tool(
      'droidex-project___pr_watch_set',
      { mode: 'notify' },
      '{"watches":[{"prNumber":7,"mode":"notify"}]}',
    ),
    'Watching PR #7',
  );
  assert.equal(
    tool('droidex-project___request_gate', { kind: 'merge-to-main', what: 'Merge', why: 'ok' }),
    'Asked you to approve a merge to main',
  );
  assert.equal(
    tool('droidex-library___memory_search', { query: 'release steps' }),
    'Searched Library memory for "release steps"',
  );
  // No DROIDEX tool row ever shows its raw MCP name.
  for (const name of [
    chat('secret_run'),
    chat('secret_list'),
    chat('pr_watch_status'),
    'droidex-library___artifact_save',
    'droidex-library___memory_retire',
  ])
    assert.doesNotMatch(tool(name, {}), /_|droidex/);
});

test('routine lookups fold under one sentence that counts them', () => {
  assert.equal(routineKind('droidex-project___list_agents'), 'list_agents');
  assert.equal(routineKind('droidex-library___memory_search'), 'library_search');
  assert.equal(routineKind('droidex-project___start_agent'), undefined);
  assert.equal(routineKind('Read'), undefined);
  assert.equal(routineKind('WaitForScript', { toolCallId: 'x' }), 'script');
  assert.equal(routineKind('WaitFor', { id: 'x', action: 'wait' }), 'background work');
  assert.equal(routineKind('WaitFor', { id: 'x', action: 'kill' }), undefined);
  assert.equal(routineKind('WaitForScript', { action: 'status' }), 'script');
  assert.equal(routineKind('WaitForScript', { action: 'kill' }), undefined);
  assert.equal(
    summarizeRoutine(['list_agents', 'read_handoff', 'list_agents', 'read_handoff']),
    'Checked on the workers twice, read 2 handoffs',
  );
  assert.equal(
    summarizeRoutine(['list_agents', 'read_handoff', 'check_limits']),
    'Checked on the workers, read 1 handoff, checked usage limits',
  );
  assert.equal(
    summarizeRoutine(['list_agents', 'read_handoff', 'check_limits', 'pr_status', 'pr_status']),
    'Checked on the workers, read 1 handoff, 3 more lookups',
  );
});

test('describeToolCall formats Droid code-mode Script and WaitForScript calls cleanly', () => {
  const withComment = describeToolCall('Script', {
    script: [
      '// @script: {"startInBackground": false}',
      "// @input: patch <<'EOF'",
      '// comment inside heredoc must be ignored',
      'EOF',
      'const dir = "/repo";',
      '// Read the three configs',
      'await tools.Read({ file_path: dir });',
    ].join('\n'),
  });
  assert.deepEqual(withComment, {
    verb: 'Ran script',
    liveVerb: 'Running script',
    object: 'Read the three configs',
    objectKind: 'text',
  });

  const noComment = describeToolCall('Script', {
    script: '\nawait tools.Execute({ command: "npm test" });\n',
  });
  assert.equal(noComment.object, 'await tools.Execute({ command: "npm test" });');

  const wait = describeToolCall('WaitForScript', { toolCallId: 'call_123' });
  assert.deepEqual(wait, {
    verb: 'Waited for script',
    liveVerb: 'Waiting for script',
    object: '',
    objectKind: 'none',
  });

  const status = describeToolCall('WaitForScript', { toolCallId: 'call_123', action: 'status' });
  assert.equal(status.verb, 'Checked script');
  assert.equal(status.liveVerb, 'Checking script');

  const kill = describeToolCall('WaitForScript', { toolCallId: 'call_123', action: 'kill' });
  assert.equal(kill.verb, 'Stopped script');
  assert.equal(kill.liveVerb, 'Stopping script');

  // The newer name waits on background agents as well as scripts.
  const waitFor = describeToolCall('WaitFor', { id: 'call_123', action: 'wait' });
  assert.equal(waitFor.verb, 'Waited for background work');
  assert.equal(waitFor.object, '');

  // An MCP tool named script keeps its server mark and is not hijacked.
  const mcpScript = describeToolCall('mcp__figma__script', { name: 'run' });
  assert.equal(mcpScript.verb, 'Script');
  assert.equal(mcpScript.source, 'figma');
});

test('isImageGenerationTool matches Codex and Droid image generation calls only', () => {
  assert.equal(isImageGenerationTool('image_generation'), true);
  assert.equal(isImageGenerationTool('GenerateImage'), true);
  assert.equal(isImageGenerationTool('droidex-canvas___canvas_image'), false);
  assert.equal(isImageGenerationTool('describe_image'), false);
  assert.equal(isImageGenerationTool('Read'), false);
  assert.equal(isImageGenerationTool(undefined), false);
});
