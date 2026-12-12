import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { parseBrief, parseTeam } from './formats.js';
import type { LeadToolPort } from './leadTools.js';
import { ProjectService } from './ProjectService.js';
import { shouldAutoApproveProjectTool } from './projectMcpPolicy.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { ProjectStore } from './projectStore.js';
import type { ProjectWake } from './types.js';

const tasks = ['T1', 'T2', 'T3', 'T4'].map((id) => ({
  id,
  title: `Build ${id}`,
  owner: 'builder',
  harness: 'codex',
  order: 1,
  done_when: 'Tests pass',
  assumptions: [],
}));
const plan = { tasks, reason: 'Split the work' };
const start = { task: 'T1', task_text: 'Implement the change', may_touch: ['docs/**'] };
const goal = 'Ship the release notes';
const user = '  Keep the examples.\nDo not push.  ';
const pr = 'https://example.org/repo/pull/42';

async function project(t: TestContext, wakes: ProjectWake[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'project-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = () => ProjectService.open(root, () => {});
  let service = await open();
  const { id } = await service.create({
    name: 'Release',
    goal,
    cwd: root,
    lead: { provider: 'claude' },
  });
  if (wakes.length) {
    const store = new ProjectStore(join(root, 'records.json'));
    await store.save([{ ...service.leadRecord(id), wakes }]);
    service = await open();
  }
  const workers = new Map<string, NonNullable<ReturnType<LeadToolPort['worker']>>>();
  const messages: string[] = [];
  const updates: string[] = [];
  const port: LeadToolPort = {
    isCurrent: () => true,
    userMessages: () => [{ id: 'm1', text: user }],
    harness: async () => ({
      available: true,
      overLimit: false,
      models: ['test'],
      defaultModel: 'test',
    }),
    worker: (taskId) => workers.get(taskId),
    async startWorker({ taskId, harness, model, queue }, bind) {
      const branch = `projects/${taskId}`;
      const workspace = { worktree: join(root, taskId), branch, ports: '5010-5019' };
      const assignment = queue
        ? { ...workspace, state: 'queued' as const, queuePosition: 1 }
        : { ...workspace, state: 'working' as const, appSessionId: `worker-${taskId}` };
      await bind(assignment);
      workers.set(taskId, {
        harness,
        model,
        branch,
        worktree: workspace.worktree,
        ports: workspace.ports,
        pending: [],
        activity: queue ? 'stopped' : 'idle',
        handoffStale: true,
        queuePosition: queue ? 1 : undefined,
      });
      return assignment;
    },
    async messageWorker(_, message) {
      messages.push(message);
      return 'now';
    },
    answeredRequest: () => undefined,
    answerWorker: async () => {},
    interruptWorker: async () => {},
    viewPullRequest: async () => 'no-pr',
    setWake: async (wake) => {
      wakes.push(wake);
    },
    showQuestion: () => {},
    updatesThisWake: () => updates.length,
    postUpdate: (_, text) => {
      updates.push(text);
      return Date.now();
    },
  };
  const server = createProjectMcpServer({ projectId: id, role: 'lead' }, service, port);
  async function call(name: string, input: Record<string, unknown>, refusal?: RegExp) {
    const entry = server.tools.find((tool) => tool.name === name);
    assert.ok(entry, name);
    const result = await entry.handler(input);
    assert.ok(typeof result !== 'string');
    assert.equal(result.content.length, 1);
    const block = result.content[0];
    assert.ok(block.type === 'text');
    assert.equal(result.isError === true, Boolean(refusal), block.text);
    if (refusal) assert.match(block.text, refusal);
    else assert.equal(block.text, JSON.stringify(JSON.parse(block.text)));
    return block.text;
  }
  const read = (path: string) => service.readFile(id, path);
  return { id, service, open, port, workers, messages, server, call, read };
}

test('only the lead gets the eleven tools and automatic approval on the Project server', async (t) => {
  const { server, id, service, port } = await project(t);
  assert.deepEqual(server.tools.map((tool) => tool.name).sort(), [
    'answer_agent',
    'ask_user',
    'interrupt_agent',
    'list_agents',
    'message_agent',
    'notify_user',
    'pr_status',
    'remember',
    'set_wake',
    'start_agent',
    'update_plan',
  ]);
  for (const { name } of server.tools) {
    assert.ok(shouldAutoApproveProjectTool('droidex-project', name, 'lead'));
    assert.ok(shouldAutoApproveProjectTool('', `mcp__droidex_project__${name}`, 'lead'));
    for (const role of ['worker', 'rescue', undefined] as const)
      assert.ok(!shouldAutoApproveProjectTool(server.name, name, role));
  }
  assert.ok(!shouldAutoApproveProjectTool(server.name, 'mcp__other__start_agent', 'lead'));
  assert.ok(!shouldAutoApproveProjectTool('other', 'start_agent', 'lead'));
  assert.ok(!shouldAutoApproveProjectTool(server.name, 'unknown', 'lead'));
  const worker = createProjectMcpServer(
    { projectId: id, role: 'worker', taskId: 'T2' },
    service,
    port,
  );
  assert.equal(worker.tools.length, 0);
  const client = await connect(t, worker);
  const reply = await client.callTool({ name: 'start_agent', arguments: start });
  assert.equal(reply.isError, true);
  assert.deepEqual(reply.content, [
    { type: 'text', text: 'start_agent is a lead tool; this session is the worker on T2.' },
  ]);
});

async function connect(t: TestContext, server: ReturnType<typeof createProjectMcpServer>) {
  const { url } = await server.start();
  t.after(() => server.close());
  assert.match(new URL(url).pathname, /^\/mcp\/[a-f0-9]{32}$/);
  assert.equal((await fetch(new URL('/mcp', url), { method: 'POST' })).status, 404);
  const client = new Client({ name: 'project-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  t.after(() => client.close());
  return client;
}

test('HTTP exposes flat Codex-safe schemas and refuses bad inputs in one plain text block', async (t) => {
  const { server } = await project(t);
  const client = await connect(t, server);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 11);
  for (const { inputSchema } of tools) {
    assert.doesNotMatch(
      JSON.stringify(inputSchema),
      /"(?:oneOf|anyOf|allOf|\$ref)":|"items":\[|"type":"null"/,
    );
  }
  const reply = await client.callTool({
    name: 'message_agent',
    arguments: { task: 'T1', sender: 'lead', text: 'x'.repeat(4812) },
  });
  assert.equal(reply.isError, true);
  assert.deepEqual(reply.content, [
    { type: 'text', text: 'text: 4,812 characters; the limit is 4,000.' },
  ]);
});

test('a stale replacement returns the user edit and its version, without losing runtime state', async (t) => {
  const { service, id, read, call } = await project(t);
  await call('start_agent', start, /There is no PLAN.md yet/);
  await call('update_plan', { ...plan, goal: 'changed' }, /^goal:/);
  await call('update_plan', { ...plan, tasks: tasks.slice(0, 1) }, /^tasks:/);
  await call(
    'update_plan',
    { ...plan, tasks: [tasks[0], { ...tasks[1], reviews: 'T1' }] },
    /a review runs on another harness/,
  );
  await call('update_plan', plan);
  const original = await read('PLAN.md');
  assert.match(original.content, /goal: Ship the release notes/);
  const edit = original.content.replace('Build T1', 'Draft notes');
  const version = await service.writeFile(id, 'PLAN.md', edit, original.version);
  const stale = await call(
    'update_plan',
    { ...plan, base_version: original.version },
    /changed since version/,
  );
  assert.ok(stale.includes(edit) && stale.includes(version));
  await call('update_plan', plan, /already exists/);
  assert.equal((await read('PLAN.md')).content, edit);
  await call('start_agent', start);
  const update = { ...plan, base_version: version };
  await call('update_plan', { ...update, tasks: tasks.slice(1) }, /T1 has a worker or is done/);
  await call(
    'update_plan',
    { ...update, tasks: [{ ...tasks[0], harness: 'claude' }, tasks[1]] },
    /T1 has run on Codex/,
  );
  await call('update_plan', { ...update, tasks: tasks.slice(0, 2) });
  assert.deepEqual(service.read(id).tasks, [
    { id: 'T1', state: 'working', workerAppSessionId: 'worker-T1' },
    { id: 'T2', state: 'planned' },
  ]);
});

test('TEAM edits are atomic, exact and idempotent, with grammar failures leaving the file alone', async (t) => {
  const { read, call } = await project(t);
  const line = { section: 'rules', text: 'No push' };
  await Promise.all([call('remember', line), call('remember', { ...line, text: 'Test first' })]);
  assert.match(await call('remember', line), /"changed":false/);
  const file = await read('TEAM.md');
  await call('remember', { ...line, text: 'two\nlines' }, /^Write one line/);
  await call('remember', { ...line, replaces: 'no push' }, /no Rules line "no push"/);
  await call('remember', { section: 'routing', text: 'review: cursor' }, /TEAM.md routing/);
  assert.deepEqual(await read('TEAM.md'), file);
  await call('remember', { ...line, text: 'Test twice', replaces: 'Test first' });
  const team = parseTeam((await read('TEAM.md')).content);
  assert.ok(team.ok);
  assert.deepEqual(team.value.rules, ['No push', 'Test twice']);
});

test('a start respects order, model, provenance and the three-worker limit even for concurrent calls', async (t) => {
  const { call, read, service, id } = await project(t);
  await call('update_plan', { ...plan, tasks: [...tasks, { ...tasks[0], id: 'T5', order: 2 }] });
  await call(
    'start_agent',
    { ...start, task: 'T5' },
    /T5 has order 2, and T1 \(order 1\) is not done yet/,
  );
  await call('start_agent', { ...start, model: 'other' }, /not a Codex model/);
  await call('start_agent', { ...start, your_words: 'invented' }, /user's own words/);
  await call('start_agent', { ...start, may_touch: Array(21).fill('*') }, /^may_touch:/);
  await call('start_agent', { ...start, may_touch: ['../file'] }, /^may_touch:/);
  const results = await Promise.all(
    tasks.map(({ id }) =>
      call('start_agent', { ...start, task: id, your_words: 'Keep the examples.' }),
    ),
  );
  assert.match(results[3], /"state":"queued"/);
  assert.equal(service.read(id).tasks.filter((task) => task.workerAppSessionId).length, 3);
  assert.match(await call('list_agents', {}), /"running":3,"limit":3/);
  const brief = parseBrief((await read('tasks/T1/BRIEF.md')).content, 'T1');
  assert.ok(brief.ok);
  assert.equal(brief.value.fields.goal, goal);
  assert.equal(brief.value.fields['your words'], 'Keep the examples.');
  assert.equal(brief.value.fields['done when'], 'Tests pass');
  await call('start_agent', start, /already has a worker/);
  await call('message_agent', { task: 'T4', sender: 'lead', text: 'Hi' }, /queued behind 3/);
});

test('only a whole original message is forwarded as the user; ending pauses without discarding the brief', async (t) => {
  const { call, messages, service, id, read } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const input = { task: 'T1', sender: 'user', text: user.trim() };
  await call('message_agent', { ...input, text: 'Do not push.' }, /copied whole/);
  await call(
    'message_agent',
    { ...input, sender: 'lead', text: ' Forwarded from project chat (user message m1):' },
    /Start with your own words/,
  );
  await call('message_agent', input);
  await call('message_agent', { ...input, sender: 'lead', text: 'Check CI' });
  assert.deepEqual(messages, [
    `Forwarded from project chat (user message m1):\n\n${user}`,
    'From the lead:\n\nCheck CI',
  ]);
  const stop = { task: 'T1', reason: 'Review' };
  await call('interrupt_agent', { ...stop, mode: 'turn' }, /idle/);
  await call('interrupt_agent', { ...stop, mode: 'end' });
  assert.equal(service.read(id).tasks[0].state, 'paused');
  await call('message_agent', input, /no running worker/);
  assert.match((await read('tasks/T1/BRIEF.md')).content, /Implement the change/);
  const file = await read('PLAN.md');
  await service.writeFile(
    id,
    'PLAN.md',
    file.content.replace('harness: codex', 'harness: claude'),
    file.version,
  );
  await call('start_agent', start, /last ran on Codex.*Claude Code/);
});

test('gated, unreadable and stale requests cannot be answered, and list_agents bounds pending detail', async (t) => {
  const { call, workers, port } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const worker = workers.get('T1');
  assert.ok(worker);
  const permission = { kind: 'permission' as const, summary: 's'.repeat(201) };
  worker.pending = [
    { ...permission, requestId: 'gate', gate: { kind: 'deploy', detail: 'vercel --prod' } },
    { ...permission, requestId: 'unknown', gate: 'unreadable' },
    { ...permission, requestId: 'safe', gate: 'none' },
    { kind: 'question', requestId: 'db', summary: 'Database?', options: ['Postgres', 'MySQL'] },
    { ...permission, requestId: 'fifth', gate: 'none' },
    { ...permission, requestId: 'sixth', gate: 'none' },
  ];
  const list = await call('list_agents', {});
  assert.ok(
    list.includes('fifth') && !list.includes('sixth') && !list.includes(permission.summary),
  );
  const answer = { task: 'T1', decision: 'allow' };
  await call(
    'answer_agent',
    { ...answer, request_id: 'gate' },
    /gated step \(deploy: `vercel --prod`\)/,
  );
  await call('answer_agent', { ...answer, request_id: 'unknown' }, /can't read/);
  await call('answer_agent', { task: 'T1', request_id: 'safe' }, /give decision/);
  await call('answer_agent', { task: 'T1', request_id: 'db', option: 'SQLite' }, /Postgres, MySQL/);
  await call('answer_agent', { ...answer, request_id: 'missing' }, /has no request/);
  port.answeredRequest = () => ({ by: 'user', at: Date.now() - 120_000 });
  await call(
    'answer_agent',
    { ...answer, request_id: 'old' },
    /answered by the user 2 minutes ago/,
  );
  assert.match(
    await call('answer_agent', { ...answer, request_id: 'safe' }),
    /"answered_by":"lead"/,
  );
});

test('pr_status retains the URL across restart, counts all checks and names only ten failures', async (t) => {
  const { call, port, open, id } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  await call('pr_status', { task: 'T1' }, /branch projects\/T1 has no pull request yet/);
  port.viewPullRequest = async () => ({
    number: 42,
    url: pr,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    reviewDecision: 'CHANGES_REQUESTED',
    statusCheckRollup: [
      { context: 'external', state: 'SUCCESS' },
      { name: 'running', status: 'IN_PROGRESS', conclusion: null },
      ...Array.from({ length: 11 }, (_, i) => ({ context: `job-${String(i)}`, state: 'FAILURE' })),
    ],
  });
  const result = await call('pr_status', { task: 'T1' });
  assert.match(result, /"passed":1,"failed":11,"pending":1/);
  assert.ok(result.includes('job-9') && !result.includes('job-10'));
  assert.match(result, /"review":"changes requested","mergeable":"yes"/);
  assert.equal((await open()).read(id).tasks[0].pullRequestUrl, pr);
  assert.ok((await call('list_agents', {})).includes(pr));
});

test('a PR wake can refresh at five; timed wakes enforce both bounds and reset offset', async (t) => {
  const wakes: ProjectWake[] = [
    { id: 'watch', kind: 'pull-request', url: pr, note: 'old' },
    ...tasks.map(({ id }) => ({
      id,
      kind: 'time' as const,
      at: Date.now() + 600_000,
      note: 'check',
    })),
  ];
  const full = await project(t, wakes);
  await full.call('update_plan', plan);
  const task = full.service.leadRecord(full.id);
  await full.service.saveLeadState(task, {
    tasks: task.tasks.map((entry) => ({ ...entry, pullRequestUrl: pr })),
  });
  await full.call(
    'set_wake',
    { kind: 'time', in_minutes: 5, note: 'check' },
    /already has 5 wakes/,
  );
  assert.match(
    await full.call('set_wake', { kind: 'pull-request', task: 'T1', note: 'new' }),
    /"wake_id":"watch"/,
  );
  const stored: ProjectWake[] = [];
  const { call, port } = await project(t, stored);
  const wake = { kind: 'time', note: 'check' };
  await call('set_wake', { ...wake, in_minutes: 4 }, /at least 5 minutes/);
  await call('set_wake', { ...wake, in_minutes: 1441 }, /at most 24 hours/);
  await call('set_wake', { ...wake, at: '2026-02-30 12:00' }, /^at:/);
  await call('set_wake', { ...wake, at: new Date().toISOString() }, /at least 5 minutes/);
  await call('set_wake', { ...wake, in_minutes: 5 });
  await call('set_wake', { ...wake, in_minutes: 1440 });
  const resetAt = Date.now() + 600_000;
  port.harness = async () => ({ available: false, overLimit: true, resetAt });
  await call('set_wake', { kind: 'limit-reset', harness: 'claude', note: 'check' });
  const reset = stored.at(-1);
  assert.ok(reset?.kind === 'time');
  assert.equal(reset.at, resetAt + 60_000);
  assert.equal(reset.note, 'Claude Code limit reset: check');
});

test('questions deduplicate at capacity, preserve a running worker, and do not spend the chat update allowance', async (t) => {
  const { service, id, call, read } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const input = { question: 'Proceed?', options: ['Yes', 'No'], task: 'T1' };
  await call('ask_user', { ...input, question: 'What is your API key?' }, /secret/);
  const first = await call('ask_user', input);
  const item = service.leadRecord(id).waiting[0];
  assert.equal(item.kind, 'question');
  assert.equal(service.read(id).tasks[0].state, 'waiting on you');
  assert.match((await read('LEAD.md')).content, /T1: Proceed/);
  assert.match(await call('list_agents', {}), /"running":1/);
  await call('start_agent', start, /waiting on your question/);
  await call('answer_agent', { task: 'T1', request_id: item.id, text: 'Yes' }, /has no request/);
  for (const task of tasks)
    await call('ask_user', { question: task.title, options: input.options });
  assert.equal(await call('ask_user', input), first);
  await call('ask_user', { ...input, question: 'More?' }, /5 questions/);
  const update = { kind: 'result', text: 'Done' };
  for (let i = 0; i < 3; i++) await call('notify_user', update);
  await call('notify_user', update, /posted 3 updates/);
  assert.equal(service.leadRecord(id).waiting.length, 5);
});

test('archive during a start prevents binding and deletion invalidates the existing tool set', async (t) => {
  const { service, id, port, call, server } = await project(t);
  await call('update_plan', plan);
  port.harness = async () => {
    await service.archive(id, true);
    return { available: true, models: ['test'], defaultModel: 'test', overLimit: false };
  };
  await call('start_agent', start, /^This Project was archived. Nothing was changed.$/);
  assert.equal(service.read(id).tasks[0].state, 'planned');
  assert.ok(!(await service.files(id)).some(({ path }) => path.endsWith('BRIEF.md')));
  await service.delete(id);
  for (const { name } of server.tools)
    await call(name, {}, /^This Project was deleted. Nothing was changed.$/);
});

test('a finished task cannot restart or lose its completion check', async (t) => {
  const { service, id, read, call } = await project(t);
  await call('update_plan', plan);
  const record = service.leadRecord(id);
  await service.saveLeadState(record, {
    tasks: record.tasks.map((task) => (task.id === 'T1' ? { ...task, state: 'done' } : task)),
  });
  await call('start_agent', start, /T1 is done/);
  const file = await read('PLAN.md');
  await call(
    'update_plan',
    {
      ...plan,
      base_version: file.version,
      tasks: [{ ...tasks[0], done_when: 'Not checked' }, tasks[1]],
    },
    /T1 is done; its done-when stays as it was/,
  );
  assert.deepEqual(await read('PLAN.md'), file);
});

test('a conflicting workspace or an edited brief prevents binding a new session', async (t) => {
  const { service, id, read, call, port } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const first = await read('tasks/T1/BRIEF.md');
  const occupied = port.worker('T1');
  assert.ok(occupied);
  port.startWorker = async (_, bind) => {
    const assignment = {
      state: 'working' as const,
      appSessionId: 'other',
      worktree: occupied.worktree,
      branch: 'another',
      ports: null,
    };
    await bind(assignment);
    return assignment;
  };
  await call('start_agent', { ...start, task: 'T2' }, /already uses this worktree/);
  assert.equal(service.read(id).tasks[1].state, 'planned');
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Edit brief' });
  const edit = first.content.replace('Implement the change', 'Revise notes');
  port.startWorker = async (_, bind) => {
    await service.writeFile(id, 'tasks/T1/BRIEF.md', edit, first.version);
    const assignment = {
      state: 'working' as const,
      appSessionId: 'replacement',
      worktree: occupied.worktree,
      branch: occupied.branch,
      ports: null,
    };
    await bind(assignment);
    return assignment;
  };
  await call('start_agent', start, /BRIEF.md changed/);
  assert.equal((await read('tasks/T1/BRIEF.md')).content, edit);
  assert.equal(service.read(id).tasks[0].state, 'paused');
});
