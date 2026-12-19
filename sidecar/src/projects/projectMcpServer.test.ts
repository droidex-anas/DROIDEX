import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { shouldAutoApproveProjectTool } from './projectMcpPolicy.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { projectToolSet } from './projectSessionTools.js';
import type { PrWatchPort } from '../pullRequests/prWatchTools.js';
import { plan, project, start, toolCaller } from '../testing/leadToolFixture.js';

const watchTools = ['pr_watch_set', 'pr_watch_status'];

test('the Project server exposes and auto-approves only the tools of its role', async (t) => {
  const { server, id, service } = await project(t);
  assert.deepEqual(server.tools.map((tool) => tool.name).sort(), [
    'answer_agent',
    'ask_user',
    'check_limits',
    'close_question',
    'interrupt_agent',
    'library_search',
    'list_agents',
    'message_agent',
    'move_task',
    'notify_user',
    'pr_status',
    ...watchTools,
    'read_handoff',
    'remember',
    'rescue',
    'resolve_task',
    'route',
    'set_wake',
    'start_agent',
    'update_plan',
  ]);
  for (const { name } of server.tools) {
    assert.ok(shouldAutoApproveProjectTool('droidex-project', name, 'lead'));
    assert.ok(shouldAutoApproveProjectTool('', `mcp__droidex_project__${name}`, 'lead'));
    assert.equal(
      shouldAutoApproveProjectTool(server.name, name, 'worker'),
      watchTools.includes(name),
    );
    for (const role of ['rescue', undefined] as const)
      assert.ok(!shouldAutoApproveProjectTool(server.name, name, role));
  }
  assert.ok(!shouldAutoApproveProjectTool(server.name, 'mcp__other__start_agent', 'lead'));
  assert.ok(!shouldAutoApproveProjectTool('other', 'start_agent', 'lead'));
  assert.ok(!shouldAutoApproveProjectTool(server.name, 'unknown', 'lead'));
  const worker = createProjectMcpServer(
    { projectId: id, role: 'worker', taskId: 'T2', workerId: 'W1' },
    service,
    {
      currentAttempt: () => undefined,
    },
  );
  const client = await connect(t, worker);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), [
    'ask',
    'library_add',
    ...watchTools,
    'read_team',
    'report',
    'request_gate',
    'write_note',
  ]);
  for (const { name, inputSchema } of tools) {
    assert.ok(shouldAutoApproveProjectTool(worker.name, name, 'worker'));
    assert.ok(shouldAutoApproveProjectTool('', `mcp__droidex_project__${name}`, 'worker'));
    assert.equal(
      shouldAutoApproveProjectTool(worker.name, name, 'lead'),
      watchTools.includes(name),
    );
    assert.ok(!shouldAutoApproveProjectTool(worker.name, name, undefined));
    // The rescue agent has its own report, served only on its own server.
    assert.equal(shouldAutoApproveProjectTool(worker.name, name, 'rescue'), name === 'report');
    assert.doesNotMatch(
      JSON.stringify(inputSchema),
      /"(?:oneOf|anyOf|allOf|\$ref)":|"items":\[|"type":"null"/,
    );
  }
  const resolution = await client.callTool({
    name: 'resolve_task',
    arguments: { task: 'T2', summary: 'Verified' },
  });
  assert.equal(resolution.isError, true);
  assert.deepEqual(resolution.content, [
    { type: 'text', text: 'resolve_task is a lead tool; this session is the worker on T2.' },
  ]);
  const reply = await client.callTool({ name: 'start_agent', arguments: start });
  assert.equal(reply.isError, true);
  assert.deepEqual(reply.content, [
    { type: 'text', text: 'start_agent is a lead tool; this session is the worker on T2.' },
  ]);
  const rescue = createProjectMcpServer({ projectId: id, role: 'rescue', taskId: 'T2' }, service, {
    current: () => undefined,
    transcript: () => Promise.resolve([]),
    finished: () => undefined,
  });
  assert.deepEqual(rescue.tools.map((tool) => tool.name).sort(), ['read_transcript', 'report']);
  for (const { name } of rescue.tools) {
    assert.ok(shouldAutoApproveProjectTool(rescue.name, name, 'rescue'));
    assert.ok(!shouldAutoApproveProjectTool(rescue.name, name, 'lead'));
  }
  assert.ok(!shouldAutoApproveProjectTool(rescue.name, 'write_note', 'rescue'));
  const rescueClient = await connect(t, rescue);
  for (const name of watchTools) {
    assert.ok(!shouldAutoApproveProjectTool(rescue.name, name, 'rescue'));
    const reply = await rescueClient.callTool({
      name,
      arguments: name === 'pr_watch_set' ? { enabled: true } : {},
    });
    assert.equal(reply.isError, true);
    assert.match(JSON.stringify(reply.content), /this session is the rescue/);
  }
});

test('Project PR watches target only the active lead or worker session', async (t) => {
  const { id, service, port, pullRequests, call } = await project(t);
  await service.bindLead(id, 'lead', service.leadRecord(id).lead);
  await call('update_plan', plan);
  await call('start_agent', start);
  const worker = service.leadRecord(id).tasks[0].workers[0];
  const { appSessionId, assignmentId, harness } = worker;
  assert.ok(appSessionId && assignmentId);
  const writes: string[] = [];
  const reads: string[] = [];
  const prAutoFix: PrWatchPort = {
    async set(input) {
      writes.push(input.appSessionId);
      return null;
    },
    status(id) {
      reads.push(id);
      return null;
    },
    async check(id) {
      reads.push(id);
      return null;
    },
  };
  const leadServer = createProjectMcpServer(
    { projectId: id, role: 'lead' },
    service,
    { ...port, prAutoFix },
    pullRequests,
  );
  const workerServer = createProjectMcpServer(
    { projectId: id, role: 'worker', taskId: 'T1', workerId: worker.id },
    service,
    { prAutoFix, currentAttempt: () => ({ appSessionId, assignmentId, harness }) },
  );
  for (const [server, own, other] of [
    [leadServer, 'lead', appSessionId],
    [workerServer, appSessionId, 'lead'],
  ] as const) {
    const invoke = toolCaller(server);
    for (const pr of ['not a PR', 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await invoke('pr_watch_set', { enabled: true, pr }, /pr:/);
    }
    await invoke('pr_watch_set', { enabled: true, pr: 42 });
    await invoke('pr_watch_status', { sessionId: own });
    await invoke('pr_watch_set', { enabled: false, sessionId: other }, /own watch/);
    await invoke('pr_watch_status', { sessionId: other, check_now: true }, /own watch/);
  }
  assert.deepEqual(writes, ['lead', appSessionId]);
  assert.deepEqual(reads, ['lead', appSessionId]);
});

async function connect(t: TestContext, server: ReturnType<typeof createProjectMcpServer>) {
  const { url, headers: bearerHeaders } = await server.start();
  const headers = Object.fromEntries(bearerHeaders.map(({ name, value }) => [name, value]));
  t.after(() => server.close());
  assert.match(new URL(url).pathname, /^\/mcp\/[a-f0-9]{32}$/);
  assert.equal((await fetch(new URL('/mcp', url), { method: 'POST', headers })).status, 404);
  const client = new Client({ name: 'project-test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  t.after(() => client.close());
  return client;
}

test('HTTP exposes flat Codex-safe schemas and refuses bad inputs in one plain text block', async (t) => {
  const { server } = await project(t);
  const client = await connect(t, server);
  const { tools } = await client.listTools();
  assert.equal(projectToolSet('lead'), 'lead-6');
  assert.equal(tools.length, 21);
  for (const { inputSchema } of tools) {
    assert.doesNotMatch(
      JSON.stringify(inputSchema),
      /"(?:oneOf|anyOf|allOf|\$ref)":|"items":\[|"type":"null"/,
    );
  }
  for (const args of [
    { query: 'Launch', personal: true },
    { query: 'Launch', limit: 9 },
    { query: '  ' },
  ]) {
    const refusal = await client.callTool({ name: 'library_search', arguments: args });
    assert.equal(refusal.isError, true);
    assert.match(JSON.stringify(refusal.content), /personal: omit this field|limit:|query:/);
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
