import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { parseBrief, parseTeam } from './formats.js';
import { goal, project, user } from '../testing/leadToolFixture.js';
import { readPullRequest } from './pullRequests.js';
import { WAKE_CAP, WAKE_CAP_ITEM_ID } from './ProjectService.js';
import { ProjectFolder } from './projectFolder.js';
import { shouldAutoApproveProjectTool } from './projectMcpPolicy.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { ProjectStore } from './projectStore.js';
import type { ProjectTask } from './types.js';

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
const pr = 'https://example.org/repo/pull/42';
const pull = {
  number: 42,
  url: pr,
  state: 'OPEN',
  isDraft: false,
  mergeable: 'MERGEABLE',
  reviewDecision: '',
  statusCheckRollup: [],
};

test('only the lead gets the eleven tools and automatic approval on the Project server', async (t) => {
  const { server, id, service, port, pullRequests } = await project(t);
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
    pullRequests,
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

test('queued workers keep their order without live sessions and a stop frees only the oldest place', async (t) => {
  const { call, workers, service, id, open } = await project(t);
  await call('update_plan', { ...plan, tasks: [...tasks, { ...tasks[0], id: 'T5' }] });
  for (const task of ['T1', 'T2', 'T3']) await call('start_agent', { ...start, task });
  await call('ask_user', question);
  assert.match(await call('start_agent', { ...start, task: 'T5' }), /"queue_position":1/);
  assert.match(await call('start_agent', { ...start, task: 'T4' }), /"queue_position":2/);
  workers.delete('T4');
  workers.delete('T5');
  const saved = (await open()).read(id);
  assert.deepEqual(saved.tasks.slice(3), [
    { id: 'T4', state: 'queued' },
    { id: 'T5', state: 'queued' },
  ]);
  await call('start_agent', { ...start, task: 'T5' }, /already has a worker/);
  const list = await call('list_agents', {});
  assert.match(list, /"running":3/);
  assert.match(list, /"task":"T4"[^}]*"state":"queued"[^}]*"queue_position":2/);
  assert.match(list, /"task":"T5"[^}]*"state":"queued"[^}]*"queue_position":1/);
  await call('interrupt_agent', end);
  assert.match(await call('list_agents', {}), /"running":2/);
  assert.deepEqual(await service.admitWorker(id, 'T4'), { state: 'queued', position: 2 });
  assert.deepEqual(await service.admitWorker(id, 'T5'), { state: 'working' });
  assert.match(await call('list_agents', {}), /"task":"T4"[^}]*"queue_position":1/);
});

test('gated, unreadable and stale requests cannot be answered, and list_agents bounds pending detail', async (t) => {
  const { call, workers, port } = await project(t);
  const answers = t.mock.method(port, 'answerWorker');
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
  assert.equal(answers.mock.callCount(), 0);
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
  assert.equal(answers.mock.callCount(), 1);
});

test('pr_status retains the URL across restart, counts all checks and names only ten failures', async (t) => {
  const { call, pullRequests, open, id, root } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  await call('pr_status', { task: 'T1' }, /branch projects\/T1 has no pull request yet/);
  pullRequests.view = async (target, cwd) => {
    assert.equal(target, 'projects/T1');
    assert.equal(cwd, root);
    return readPullRequest(
      JSON.stringify({
        ...pull,
        reviewDecision: 'CHANGES_REQUESTED',
        statusCheckRollup: [
          { context: 'external', state: 'SUCCESS' },
          { name: 'running', status: 'IN_PROGRESS', conclusion: null },
          ...Array.from({ length: 11 }, (_, i) => ({
            context: `job-${String(i)}`,
            state: 'FAILURE',
          })),
        ],
      }),
    );
  };
  const result = await call('pr_status', { task: 'T1' });
  assert.match(result, /"passed":1,"failed":11,"pending":1/);
  assert.ok(result.includes('job-9') && !result.includes('job-10'));
  assert.match(result, /"review":"changes requested","mergeable":"yes"/);
  const restarted = await open();
  assert.equal(restarted.leadRecord(id).tasks[0].pullRequestUrl, pr);
  assert.ok(!('pullRequestUrl' in restarted.read(id).tasks[0]));
  assert.ok((await call('list_agents', {})).includes(pr));
});

test('a PR wake can refresh at five; timed wakes enforce both bounds and reset offset', async (t) => {
  const { call, port, pullRequests, service, id } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  pullRequests.view = async () => readPullRequest(JSON.stringify(pull));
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
  const reset = service.leadRecord(id).wakes.at(-1);
  assert.ok(reset?.kind === 'time');
  assert.equal(reset.at, resetAt + 60_000);
  assert.equal(reset.note, 'Claude Code limit reset: check');
  await call('set_wake', { ...wake, in_minutes: 15 });
  const watch = { kind: 'pull-request', task: 'T1', note: 'old' };
  const first = await call('set_wake', watch);
  await call('set_wake', { ...wake, in_minutes: 5 }, /already has 5 wakes/);
  assert.equal(await call('set_wake', { ...watch, note: 'new' }), first);
  assert.equal(service.leadRecord(id).wakes.length, 5);
  assert.equal(service.leadRecord(id).wakes.at(-1)?.note, 'new');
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

test('the cap and five lead questions coexist, even when the lead repeats the cap text', async (t) => {
  const { service, id, call, open } = await project(t);
  for (let i = 0; i < WAKE_CAP; i++) {
    await service.queueWake(id, { kind: 'report', text: 'Update' });
    const batch = await service.claimLeadWake(id);
    await service.settleLeadWake(
      id,
      batch.map((wake) => wake.id),
    );
  }
  await service.queueWake(id, { kind: 'report', text: 'Held' });
  const ask = (question: string) => call('ask_user', { question, options: ['Yes', 'No'] });
  await Promise.all([ask('Ship?'), service.claimLeadWake(id)]);
  const cap = service.leadRecord(id).waiting.find((item) => item.id === WAKE_CAP_ITEM_ID);
  assert.ok(cap);
  await ask(cap.text);
  for (const text of ['When?', 'Where?', 'Why?']) await ask(text);
  assert.equal(await service.answerQuestion(id, cap.id), undefined);
  const saved = (await open()).leadRecord(id).waiting;
  assert.equal(saved.length, 6);
  assert.equal(saved.filter((item) => item.text === cap.text).length, 2);
  await service.continueGoal(id);
  assert.deepEqual(
    (await open()).leadRecord(id).waiting,
    saved.filter((item) => item.id !== cap.id),
  );
});

test('a wake set by a replaced lead never reaches the stored queue', async (t) => {
  const { id, call, port, open } = await project(t);
  const save = ProjectStore.prototype.save;
  t.mock.method(
    ProjectStore.prototype,
    'save',
    function (this: ProjectStore, ...args: Parameters<typeof save>) {
      port.isCurrent = () => false;
      return save.apply(this, args);
    },
  );
  await call('set_wake', { kind: 'time', in_minutes: 5, note: 'Check' }, /no longer active/);
  assert.deepEqual((await open()).leadRecord(id).wakes, []);
});

test('a finished task cannot restart or lose its completion check', async (t) => {
  const { read, call } = await project(t, [{ id: 'T1', state: 'done' }]);
  await call('update_plan', plan);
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

const question = { task: 'T1', question: 'First?', options: ['Yes', 'No'] };
const end = { task: 'T1', mode: 'end', reason: 'Review' };
const briefPath = 'tasks/T1/BRIEF.md';

test('cancelled admission withdraws the binding and brief and allows a retry', async (t) => {
  const { service, id, call, port, open } = await project(t);
  await call('update_plan', plan);
  const launch = port.startWorker;
  port.startWorker = async (input, bind) => {
    await launch(input, bind);
    await service.rename(id, 'Renamed');
    throw new Error('Admission cancelled');
  };
  await call('start_agent', start, /Admission cancelled/);
  const saved = (await open()).read(id);
  assert.equal(saved.name, 'Renamed');
  assert.deepEqual(saved.tasks[0], { id: 'T1', state: 'planned' });
  assert.ok(!(await service.files(id)).some(({ path }) => path === briefPath));
  port.startWorker = launch;
  await call('start_agent', start);
});

test('a failed restart restores the paused worker and only its own brief edit', async (t) => {
  const { service, id, call, port, read } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  await call('interrupt_agent', end);
  const previous = await read(briefPath);
  const launch = port.startWorker;
  const restart = { ...start, task_text: 'Try again' };
  port.startWorker = async (input, bind) => {
    await launch(input, bind);
    throw new Error('Admission cancelled');
  };
  await call('start_agent', restart, /Admission cancelled/);
  assert.deepEqual(await read(briefPath), previous);
  const edited = previous.content.replace(start.task_text, 'Edited');
  port.startWorker = async (input, bind) => {
    await launch(input, bind);
    await service.writeFile(id, briefPath, edited, (await read(briefPath)).version);
    throw new Error('Admission cancelled');
  };
  await call('start_agent', restart, /Admission cancelled/);
  assert.equal((await read(briefPath)).content, edited);
  assert.equal(service.read(id).tasks[0].state, 'paused');
});

test('a record failure during binding leaves no brief', async (t) => {
  const { service, id, call } = await project(t);
  await call('update_plan', plan);
  t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  await call('start_agent', start, /Disk full/);
  assert.ok(!(await service.files(id)).some(({ path }) => path === briefPath));
});

test('a replacement lead can restart a task only after the first start settles', async (t) => {
  const { service, id, call, port, read, pullRequests } = await project(t);
  await call('update_plan', plan);
  const launch = port.startWorker;
  const replacement = createProjectMcpServer(
    { projectId: id, role: 'lead' },
    service,
    { ...port },
    pullRequests,
  );
  const retry = replacement.tools.find((tool) => tool.name === 'start_agent');
  assert.ok(retry);
  let attempt: ProjectTask | undefined;
  port.startWorker = async (input, bind) => {
    await launch(input, bind);
    attempt = service.leadRecord(id).tasks[0];
    await service.releaseWorker(id, 'T1', 'paused', attempt);
    const refused = await retry.handler(start);
    assert.ok(typeof refused !== 'string' && refused.isError);
    assert.deepEqual(refused.content, [{ type: 'text', text: 'T1 is still starting.' }]);
    return undefined;
  };
  await call('start_agent', start, /not admitted/);
  assert.deepEqual(service.read(id).tasks[0], { id: 'T1', state: 'planned' });
  await assert.rejects(read(briefPath), /does not exist/);
  const admitted = await retry.handler({ ...start, task_text: 'Replacement' });
  assert.ok(attempt && typeof admitted !== 'string' && !admitted.isError);
  await service.releaseWorker(id, 'T1', 'paused', attempt);
  assert.equal(service.read(id).tasks[0].state, 'working');
  assert.match((await read(briefPath)).content, /Replacement/);
});

test('a refused queue admission withdraws its brief', async (t) => {
  const { service, id, call, port } = await project(t);
  await call('update_plan', plan);
  for (const { id } of tasks.slice(0, 3)) await call('start_agent', { ...start, task: id });
  const launch = port.startWorker;
  port.startWorker = async (input, bind) => {
    await launch(input, bind);
    return null;
  };
  await call('start_agent', { ...start, task: 'T4' }, /not admitted/);
  assert.ok(!(await service.files(id)).some(({ path }) => path === 'tasks/T4/BRIEF.md'));
  assert.deepEqual(service.leadRecord(id).tasks[3], { id: 'T4', state: 'planned' });
});

test('a stop settles the ended assignment across a rename', async (t) => {
  const { service, id, call, port, open } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  port.interruptWorker = async () => {
    await service.rename(id, 'Renamed');
  };
  await call('interrupt_agent', end);
  const saved = (await open()).read(id);
  assert.equal(saved.name, 'Renamed');
  assert.equal(saved.tasks[0].state, 'paused');
});

test('retrying an end after a failed save lets the lead restart the stopped worker', async (t) => {
  const { service, id, call, port, workers } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  port.interruptWorker = async () => {
    if (!workers.delete('T1')) throw new Error('Worker already closed');
  };
  const failure = t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  await call('interrupt_agent', end, /Disk full/);
  failure.mock.restore();
  assert.match(await call('interrupt_agent', end), /already stopped/);
  assert.equal(service.read(id).tasks[0].state, 'paused');
  await call('start_agent', start);
  assert.equal(service.read(id).tasks[0].state, 'working');
});

test('a replacement lead invalidates a TEAM edit queued behind another write', async (t) => {
  const { service, id, read, port, call } = await project(t);
  const before = await read('TEAM.md');
  const write = ProjectFolder.prototype.write;
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.mock.method(
    ProjectFolder.prototype,
    'write',
    async function (this: ProjectFolder, ...args: Parameters<typeof write>) {
      if (args[1] === 'notes/first.md') await blocked;
      return write.apply(this, args);
    },
  );
  const first = service.writeFile(id, 'notes/first.md', 'A note');
  const edit = call('remember', { section: 'rules', text: 'Old lead' }, /no longer active/);
  await Promise.resolve();
  port.isCurrent = () => false;
  release();
  await Promise.all([first, edit]);
  assert.deepEqual(await read('TEAM.md'), before);
});

test('a lead replaced during record save cannot commit its question', async (t) => {
  const { service, port, id, call, open } = await project(t);
  await call('update_plan', plan);
  const save = ProjectStore.prototype.save;
  t.mock.method(
    ProjectStore.prototype,
    'save',
    function (this: ProjectStore, ...args: Parameters<typeof save>) {
      port.isCurrent = () => false;
      return save.apply(this, args);
    },
  );
  await call('ask_user', question, /no longer active/);
  assert.deepEqual((await open()).leadRecord(id).waiting, []);
  assert.deepEqual(service.leadRecord(id).waiting, []);
});

test('lead replacement between the plan and record writes restores the old plan', async (t) => {
  const { port, call, read, open, id } = await project(t);
  await call('update_plan', plan);
  const previous = await read('PLAN.md');
  const save = ProjectStore.prototype.save;
  t.mock.method(
    ProjectStore.prototype,
    'save',
    function (this: ProjectStore, ...args: Parameters<typeof save>) {
      port.isCurrent = () => false;
      return save.apply(this, args);
    },
  );
  await call(
    'update_plan',
    { ...plan, base_version: previous.version, tasks: tasks.slice(1) },
    /no longer active/,
  );
  assert.deepEqual(await read('PLAN.md'), previous);
  assert.equal((await open()).read(id).tasks.length, 4);
});

test('a question committed just before lead replacement is not displayed by the old lead', async (t) => {
  const { published, port, call, id, open } = await project(t);
  await call('update_plan', plan);
  const display = t.mock.method(port, 'showQuestion');
  published.mock.mockImplementation(() => {
    port.isCurrent = () => false;
  });
  await call('ask_user', question);
  assert.equal((await open()).leadRecord(id).waiting.length, 1);
  assert.equal(display.mock.callCount(), 0);
});

for (const state of ['working', 'waiting']) {
  test(`the file editor cannot remove a ${state} task`, async (t) => {
    const { service, id, call, read } = await project(t);
    await call('update_plan', plan);
    if (state === 'working') await call('start_agent', start);
    else await call('ask_user', question);
    const file = await read('PLAN.md');
    const edit = file.content.replace(/## T1:[\s\S]*?(?=## T2:)/, '');
    await assert.rejects(service.writeFile(id, 'PLAN.md', edit, file.version), /T1/);
    assert.deepEqual(await read('PLAN.md'), file);
    assert.equal(service.read(id).tasks[0].id, 'T1');
  });
}

test('overlapping questions restore the latest worker state only after the last answer', async (t) => {
  const { id, call, open } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  await call('ask_user', question);
  await call('ask_user', { ...question, question: 'Second?' });
  const saved = (await open()).leadRecord(id);
  await call('interrupt_agent', end);
  const restarted = await open();
  await restarted.answerQuestion(id, saved.waiting[1].id);
  assert.equal(restarted.read(id).tasks[0].state, 'waiting on you');
  await restarted.answerQuestion(id, saved.waiting[0].id);
  const final = (await open()).leadRecord(id);
  assert.equal(final.tasks[0].state, 'paused');
  assert.deepEqual(final.waiting, []);
});

test('a malformed plan can be listed, compared by raw version and repaired', async (t) => {
  const { root, id, read, call } = await project(t);
  await call('update_plan', plan);
  const original = await read('PLAN.md');
  await writeFile(join(root, id, 'PLAN.md'), 'unfinished edit');
  const { version } = await read('PLAN.md');
  assert.ok((await call('list_agents', {})).includes(version));
  await call('update_plan', { ...plan, base_version: original.version }, /unfinished edit/);
  await call('update_plan', { ...plan, base_version: version });
  assert.deepEqual(await read('PLAN.md'), original);
});

test('a hand-added task can label an update and start without resaving the plan', async (t) => {
  const { root, id, read, call, open } = await project(t);
  await call('update_plan', plan);
  const { content } = await read('PLAN.md');
  await writeFile(join(root, id, 'PLAN.md'), content.replaceAll('T1', 'T5'));
  await call('notify_user', { task: 'T5', kind: 'result', text: 'Ready' });
  await call('start_agent', { ...start, task: 'T5' });
  assert.deepEqual(
    (await open()).read(id).tasks.map(({ id, state }) => [id, state]),
    [
      ['T5', 'working'],
      ['T2', 'planned'],
      ['T3', 'planned'],
      ['T4', 'planned'],
    ],
  );
});

test('arming a PR wake resolves the current branch even after pr_status cached a URL', async (t) => {
  const { call, pullRequests, service, id } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  pullRequests.view = async () => readPullRequest(JSON.stringify(pull));
  await call('pr_status', { task: 'T1' });
  const url = pr.replace('42', '43');
  pullRequests.view = async () => readPullRequest(JSON.stringify({ ...pull, number: 43, url }));
  const input = { kind: 'pull-request', task: 'T1', note: 'CI' };
  const armed = await call('set_wake', input);
  assert.ok(armed.includes(url));
  assert.equal(await call('set_wake', input), armed);
  assert.equal(service.leadRecord(id).wakes.length, 1);
  pullRequests.view = async () => ({ status: 'no-pr' });
  await call('set_wake', input, /no pull request/);
});

test('a reset wake can be imminent but not elapsed or beyond 24 hours', async (t) => {
  const { port, call, service, id } = await project(t);
  const input = { kind: 'limit-reset', harness: 'claude', note: 'CI' };
  let resetAt = Date.now() + 120_000;
  port.harness = async () => ({ available: false, overLimit: true, resetAt });
  await call('set_wake', input);
  const wake = service.leadRecord(id).wakes[0];
  assert.ok(wake.kind === 'time');
  assert.equal(wake.at, resetAt + 60_000);
  resetAt = Date.now() - 120_000;
  await call('set_wake', input, /future/);
  resetAt = Date.now() + 86_400_000;
  await call('set_wake', input, /at most 24 hours/);
});

test('string limits and refusals count Unicode code points', async (t) => {
  const { call } = await project(t);
  const text = '𠮷'.repeat(300);
  await call('remember', { section: 'rules', text });
  await call(
    'remember',
    { section: 'rules', text: `${text}a` },
    /301 characters; the limit is 300/,
  );
});

test('ordinary prose starting with Forwarded is not a forwarded caption', async (t) => {
  const { call, messages } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const text = 'Forwarded from project chat means the user wrote it.';
  await call('message_agent', { task: 'T1', sender: 'lead', text });
  assert.deepEqual(messages, [`From the lead:\n\n${text}`]);
});
