import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { deferred } from '../testing/deferred.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { writeProviderConversation } from '../testing/historyCharacterizationSupport.js';
import { createSessionManagerTestContext } from '../testing/sessionManagerTestContext.js';
import { ProjectRuntime } from './ProjectRuntime.js';
import { ProjectService } from './ProjectService.js';
import { PROJECT_MCP_SERVER_NAME } from './projectMcpPolicy.js';
import { ProjectStore } from './projectStore.js';
import type { ProjectTask } from './types.js';

/**
 * A Project runtime over a real SessionManager, whose history loads when
 * `historyLoaded` resolves. `tasks` is what an earlier run left in the record.
 */
async function projectRuntime(tasks: ProjectTask[] = []) {
  const observer: { runtime?: ProjectRuntime } = {};
  const h = createSessionManagerTestContext({
    projectTools: {
      serve: async (session) => observer.runtime?.serve(session),
      mayContinue: async (id) => (await observer.runtime?.mayContinue(id)) ?? false,
    },
    beforeFirstTurn: (session, clientRef) =>
      h.manager.chatLaunches.beforeFirstTurn(session, clientRef),
    onEvent: (event) => {
      h.manager.chatLaunches.observe(event);
      observer.runtime?.observe(event);
    },
  });
  const historyLoaded = deferred();
  const problems: string[] = [];
  const root = join(h.home, 'projects');
  const created = await ProjectService.open(root, () => undefined);
  const { id } = await created.create({
    name: 'Release',
    goal: 'Ship it',
    cwd: h.home,
    lead: { provider: 'droid' },
  });
  const store = new ProjectStore(join(root, 'records.json'));
  const [record] = await store.load();
  assert.ok(record);
  await store.save([{ ...record, tasks }]);
  const projects = await ProjectService.open(root, () => undefined);
  const runtime = new ProjectRuntime(
    projects,
    {
      chatLaunches: h.manager.chatLaunches,
      handle: (command) => h.handle(command),
      approveFor: () => Promise.resolve(false),
      answerQuestion: () => false,
      whenSessionsKnown: () => historyLoaded.promise.then(() => h.manager.whenSessionsKnown()),
    },
    { view: () => Promise.reject(new Error('no pull requests here')) },
    (_projectId, message) => problems.push(message),
  );
  observer.runtime = runtime;
  return { h, runtime, projects, id, historyLoaded, problems };
}

test('the first wake starts the lead with it as its first prompt, and later wakes reuse the chat', async (t) => {
  const { h, runtime, projects, id, historyLoaded, problems } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    // Changes run in order, so this lands after any save the queue began.
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);

  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  const starting = runtime.start();
  // A due wake waits for history: before it loads, a lead that exists looks missing.
  await h.waitForIdle();
  assert.equal(h.runtime.createCalls.length, 0);
  historyLoaded.resolve();
  await starting;

  await lead.waitForPrompts(1);
  assert.match(lead.prompts[0] ?? '', /Ship it/);
  const leadId = projects.find(id)?.lead.appSessionId;
  assert.ok(leadId);
  assert.equal(h.manager.sessionSummary(leadId)?.autonomy, 'high');
  assert.equal(h.manager.sessionSummary(leadId)?.projectTools, 'lead-1');
  assert.deepEqual((await runtime.serve({ id: leadId }))?.caller, { projectId: id, role: 'lead' });

  const [project] = h.runtime.createCalls[0]?.mcpServers ?? [];
  assert.ok(project && 'type' in project && project.type === 'http');
  assert.equal(project.name, PROJECT_MCP_SERVER_NAME);
  assert.equal((await fetch(project.url, { method: 'POST' })).status, 401);
  const headers = Object.fromEntries(project.headers.map(({ name, value }) => [name, value]));
  const client = new Client({ name: 'project-runtime-test', version: '1' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(project.url), { requestInit: { headers } }),
    );
    assert.ok((await client.listTools()).tools.some(({ name }) => name === 'list_agents'));
  } finally {
    await client.close();
  }

  await projects.queueWake(id, { kind: 'message', text: 'Also the changelog' });
  await lead.waitForPrompts(2);
  assert.match(lead.prompts[1] ?? '', /Also the changelog/);
  assert.equal(h.runtime.createCalls.length, 1);
  assert.deepEqual(problems, []);
});

test("a closed lead's tools stop working, even once the chat reopens", async (t) => {
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  historyLoaded.resolve();
  await runtime.start();
  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  await lead.waitForPrompts(1);
  const leadId = projects.find(id)?.lead.appSessionId;
  assert.ok(leadId);
  const served = await runtime.serve({ id: leadId });
  const list = served?.server.tools.find((tool) => tool.name === 'list_agents');
  assert.ok(list);
  const listed = async () => {
    const reply = await list.handler({});
    assert.ok(typeof reply !== 'string');
    const [block] = reply.content;
    assert.ok(block?.type === 'text');
    return block.text;
  };
  assert.doesNotMatch(await listed(), /no longer active/);

  await h.handle({ type: 'session.close', appSessionId: leadId });
  assert.match(await listed(), /no longer active/);
  writeProviderConversation(h.home, lead.sessionId, 'Ship it');
  h.runtime.loadQueue.set(lead.sessionId, [new FakeFactorySession(lead.sessionId, {}, h.calls)]);
  await h.handle({ type: 'session.resume', appSessionId: leadId });
  assert.ok(h.manager.liveRuntime(leadId));
  assert.match(await listed(), /no longer active/);
});

test('a started worker missing from history after a restart keeps its start for the user to check', async (t) => {
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime([
    {
      id: 'T1',
      state: 'working',
      workerAppSessionId: 'worker-T1',
      assignmentId: 'assignment-1',
      pendingStart: { previous: { state: 'planned' }, briefVersion: 'v1' },
    },
  ]);
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  historyLoaded.resolve();
  await runtime.start();
  const record = projects.find(id);
  assert.equal(record?.tasks[0]?.workerAppSessionId, 'worker-T1');
  assert.ok(record?.tasks[0]?.pendingStart);
  assert.deepEqual(
    record.waiting.map(({ kind, taskId }) => ({ kind, taskId })),
    [{ kind: 'failure', taskId: 'T1' }],
  );
});
