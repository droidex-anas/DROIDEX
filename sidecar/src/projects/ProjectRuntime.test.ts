import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { PermissionRequest, ProviderStatus, SessionSummary } from '@droidex/protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { git } from '../gitWorktrees.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import { PROJECT_WORKER_GUIDE } from '../sessionGuidance.js';
import { openChildForParent } from '../testing/childSettingsTestSupport.js';
import { deferred } from '../testing/deferred.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { writeProviderConversation } from '../testing/historyCharacterizationSupport.js';
import { end, plan, start, testLimits, toolCaller } from '../testing/leadToolFixture.js';
import { createSessionManagerTestContext } from '../testing/sessionManagerTestContext.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { ProjectFolder } from './projectFolder.js';
import { PortRanges } from './portRanges.js';
import { ProjectRuntime } from './ProjectRuntime.js';
import { ProjectService } from './ProjectService.js';
import { PROJECT_MCP_SERVER_NAME } from './projectMcpPolicy.js';
import { ProjectStore } from './projectStore.js';
import type { routeTask } from './routing.js';
import type { ProjectTask } from './types.js';

/**
 * A Project runtime over a real SessionManager, whose history loads when
 * `historyLoaded` resolves. `tasks` is what an earlier run left in the record.
 */
async function projectRuntime(tasks: ProjectTask[] = [], harnessLimits = testLimits()) {
  const observer: { runtime?: ProjectRuntime } = {};
  type Served = NonNullable<Awaited<ReturnType<ProjectRuntime['serve']>>>;
  const served = new Map<Served['caller']['role'], Served>();
  const h = createSessionManagerTestContext({
    beforeFirstTurn: (session, clientRef) =>
      h.manager.chatLaunches.beforeFirstTurn(session, clientRef),
    projectTools: {
      async serve(session) {
        const entry = await observer.runtime?.serve(session);
        if (entry) served.set(entry.caller.role, entry);
        return entry;
      },
      async mayContinue(appSessionId) {
        return (await observer.runtime?.mayContinue(appSessionId)) ?? false;
      },
    },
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
      harnessLimits,
      handle: (command) => h.handle(command),
      approveFor: (...args) => h.manager.approveFor(...args),
      answerQuestion: (...args) => h.manager.answerQuestion(...args),
      whenSessionsKnown: () => historyLoaded.promise.then(() => h.manager.whenSessionsKnown()),
    },
    { view: () => Promise.reject(new Error('no pull requests here')) },
    (_projectId, message) => problems.push(message),
    new PortRanges(join(h.home, 'port-leases')),
  );
  observer.runtime = runtime;
  return { h, runtime, projects, id, historyLoaded, problems, served };
}

async function initWorktreeRepo(cwd: string) {
  await git(cwd, ['init', '-q']);
  const source = join(cwd, '.git', 'project-test-object');
  await writeFile(source, '');
  const tree = await git(cwd, ['hash-object', '-w', '-t', 'tree', source]);
  const author = 'Project Fixture <test@example.invalid> 1600000000 +0000';
  await writeFile(source, `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\nInitial tree\n`);
  const commit = await git(cwd, ['hash-object', '-w', '-t', 'commit', source]);
  await git(cwd, ['update-ref', 'HEAD', commit]);
}

test('the first wake starts the lead with it as its first prompt, and later wakes reuse the chat', async (t) => {
  const { h, runtime, projects, id, historyLoaded, problems, served } = await projectRuntime();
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
  assert.deepEqual(served.get('lead')?.caller, { projectId: id, role: 'lead' });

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

async function leadWithLimits(t: TestContext, limits?: HarnessLimits) {
  const { h, runtime, projects, id, served } = await projectRuntime([], limits);
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  await runtime.deliver(id, 'Ship it', () => true);
  const server = served.get('lead')?.server;
  assert.ok(server);
  const call = toolCaller(server);
  await call('update_plan', {
    ...plan,
    tasks: [{ ...plan.tasks[0], harness: 'droid' }, plan.tasks[1]],
  });
  return { call, h, projects, id };
}

test('start_agent and limit-reset use the exhausted window, not an earlier reset', async (t) => {
  const reset = Date.now() + 3_600_000;
  const { call, projects, id } = await leadWithLimits(
    t,
    testLimits(() => ({
      meters: [
        { id: 'five', window: 'five_hour', usedPercent: 12, resetsAt: reset - 600_000 },
        { id: 'week', window: 'weekly', usedPercent: 100, resetsAt: reset },
      ],
    })),
  );
  const refusal = await call('start_agent', start, /Droid is past its usage limit until/);
  const time = new Date(reset).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  assert.ok(refusal.includes(time), refusal);
  const wake: { wake_id: string } = JSON.parse(
    await call('set_wake', { kind: 'limit-reset', harness: 'droid', note: 'Retry' }),
  );
  assert.deepEqual(projects.leadRecord(id).wakes, [
    { id: wake.wake_id, kind: 'time', at: reset + 60_000, note: 'Droid limit reset: Retry' },
  ]);
});

test('limit-reset uses the soonest known reset when neither window is over', async (t) => {
  const reset = Date.now() + 3_600_000;
  const { call } = await leadWithLimits(
    t,
    testLimits(() => ({
      meters: [
        { id: 'five', window: 'five_hour', usedPercent: 60, resetsAt: reset + 600_000 },
        { id: 'week', window: 'weekly', usedPercent: 20, resetsAt: reset },
      ],
    })),
  );
  const wake: { at: string } = JSON.parse(
    await call('set_wake', { kind: 'limit-reset', harness: 'droid', note: 'Retry' }),
  );
  assert.equal(wake.at, new Date(reset + 60_000).toISOString());
  await call('set_wake', { kind: 'limit-reset', harness: 'devin', note: 'Retry' }, /no reset time/);
});

test('start_agent refuses an enabled but signed-out Droid Alt even when Main is ready', async (t) => {
  const { call, h } = await leadWithLimits(t);
  const dir = join(h.home, '.droid-alt-home', '.factory');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'auth.v2.key'), '');
  const result: Awaited<ReturnType<HarnessLimits['read']>> = JSON.parse(
    await call('check_limits', { harness: 'droid' }),
  );
  assert.deepEqual(
    result.harnesses.map(({ profile, signed_in }) => [profile, signed_in]),
    [
      ['main', true],
      ['alt', false],
    ],
  );
  await call(
    'start_agent',
    { ...start, profile: 'alt' },
    /Droid is not installed or not signed in/,
  );
});

test('route distinguishes missing and signed-out harnesses and prices the selected default', async (t) => {
  const first = { id: 'first', displayName: 'First', isCustom: false };
  const preferred = { ...first, id: 'preferred', isDefault: true };
  const catalog: ProviderStatus[] = [
    { provider: 'claude', readiness: 'unauthenticated', models: [] },
    { provider: 'opencode', readiness: 'missing', models: [] },
    { provider: 'codex', readiness: 'ready', defaultModelId: 'gone', models: [first, preferred] },
    { provider: 'droid', readiness: 'ready', models: [first] },
    {
      provider: 'devin',
      readiness: 'ready',
      defaultModelId: 'included',
      models: [preferred, { ...first, id: 'included', costTier: 'Free' }],
    },
  ];
  const limits = testLimits(undefined, (provider) =>
    catalog.some((entry) => entry.provider === provider && entry.readiness === 'ready'),
  );
  const { call, h } = await leadWithLimits(t, limits);
  t.mock.method(h.manager.chatLaunches, 'catalog', async () => catalog);
  const result: ReturnType<typeof routeTask> = JSON.parse(await call('route', { task: 'T1' }));
  assert.deepEqual(
    result.options.map(({ harness, model, cost }) => [harness, model, cost]),
    [
      ['devin', 'included', 'free'],
      ['droid', 'first', 'unknown'],
      ['codex', 'preferred', 'unknown'],
    ],
  );
  assert.deepEqual(result.skipped, [
    { harness: 'claude', reason: 'Claude Code (not signed in)' },
    { harness: 'opencode', reason: 'OpenCode (not installed)' },
  ]);
});

test("a closed lead's tools stop working, even once the chat reopens", async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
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
  const list = served.get('lead')?.server.tools.find((tool) => tool.name === 'list_agents');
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

test(
  'a Project worker can report after launch and resume, but the closed server cannot write',
  { timeout: 15_000 },
  async (t) => {
    const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
    t.after(async () => {
      runtime.close();
      await projects.rename(id, 'Release');
      await h.dispose();
    });
    await initWorktreeRepo(h.home);

    const lead = new FakeFactorySession('lead', {}, h.calls);
    const worker = new FakeFactorySession('worker', {}, h.calls);
    h.runtime.createQueue.push(lead, worker);
    historyLoaded.resolve();
    await runtime.start();
    await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
    await lead.waitForPrompts(1);
    const leadServer = served.get('lead')?.server;
    assert.ok(leadServer);
    const callLead = toolCaller(leadServer);
    await callLead('update_plan', {
      ...plan,
      tasks: plan.tasks.slice(0, 2).map((task) => ({ ...task, harness: 'droid' })),
    });
    const {
      app_session_id: workerId,
      worktree,
      ports,
    }: {
      app_session_id: string;
      worktree: string;
      ports: string;
    } = JSON.parse(await callLead('start_agent', start));
    const env = {
      DROIDEX_PORT_RANGE: '4100-4109',
      DROIDEX_PORT_START: '4100',
      DROIDEX_PORT_END: '4109',
    };
    assert.equal(ports, '4100-4109');
    const brief = (await projects.readFile(id, 'tasks/T1/BRIEF.md')).content;
    assert.match(brief, /^ports: 4100-4109$/m);
    assert.deepEqual(h.runtime.createCalls.at(-1)?.extraEnv, env);
    assert.equal(h.runtime.createCalls.at(-1)?.systemPrompt, PROJECT_WORKER_GUIDE);
    await worker.waitForPrompts(1);
    assert.equal(worker.prompts[0], brief);
    assert.equal(h.manager.sessionSummary(workerId)?.projectTools, 'worker-1');
    const workerServer = served.get('worker')?.server;
    assert.ok(workerServer);
    const callWorker = toolCaller(workerServer);
    await callWorker('report', { status: 'working', summary: 'First handoff' });
    const handoff = () => callLead('read_handoff', { task: 'T1' });
    assert.match(await handoff(), /"stale":false/);
    const changed = join(worktree, 'a dirty file.txt');
    await writeFile(changed, 'dirty');
    const newest = Date.now() / 1_000 + 1;
    await utimes(changed, newest, newest);
    assert.match(await handoff(), /An uncommitted change is newer/);

    await h.handle({ type: 'session.close', appSessionId: workerId });
    writeProviderConversation(h.home, worker.sessionId, 'Implement the change');
    h.runtime.loadQueue.set(worker.sessionId, [
      new FakeFactorySession(worker.sessionId, {}, h.calls),
    ]);
    await h.handle({ type: 'session.resume', appSessionId: workerId });
    assert.deepEqual(h.runtime.loadCalls.at(-1)?.handlers.extraEnv, env);
    await openChildForParent(h, workerId, {
      childSessionId: 'child-logical',
      providerSessionId: 'child-backend',
      role: 'worker',
      modelId: 'worker-model',
    });
    assert.deepEqual(h.runtime.loadCalls.at(-1)?.handlers.extraEnv, env);
    const resumedServer = served.get('worker')?.server;
    assert.ok(resumedServer && resumedServer !== workerServer);
    await callWorker(
      'report',
      { status: 'working', summary: 'Stale write' },
      /no longer the worker/,
    );
    await toolCaller(resumedServer)('report', { status: 'working', summary: 'Resumed handoff' });
    assert.match(await handoff(), /Resumed handoff/);

    await callLead('interrupt_agent', end);
    h.runtime.createQueue.push(new Error('Fixture refused the start'));
    await callLead('start_agent', { ...start, task: 'T2' }, /Fixture refused the start/);
    assert.deepEqual(h.runtime.createCalls.at(-1)?.extraEnv, env);
    assert.match(await callLead('start_agent', { ...start, task: 'T2' }), /"ports":"4100-4109"/);
  },
);

test('OpenCode and Devin briefs, lead messages and forwarded user captions stay unchanged', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  historyLoaded.resolve();
  await runtime.start();
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  await projects.queueWake(id, { kind: 'message', text: 'Keep the examples.' });
  await lead.waitForPrompts(1);
  await h.waitForIdle();
  const server = served.get('lead')?.server;
  assert.ok(server);
  const callLead = toolCaller(server);
  const providers = ['opencode', 'devin'] as const;
  const chats = h.manager.chatLaunches;
  const summaries = new Map<string, SessionSummary>();
  const firstPrompts = new Map<string, string>();
  const followUps = new Map<string, string>();
  const get = chats.get.bind(chats);
  t.mock.method(chats, 'catalog', async () =>
    providers.map((provider) => ({
      provider,
      readiness: 'ready',
      models: [{ id: 'test-model', displayName: 'Test', isCustom: false }],
    })),
  );
  t.mock.method(
    chats,
    'get',
    (appSessionId: string) => summaries.get(appSessionId) ?? get(appSessionId),
  );
  t.mock.method(chats, 'isLive', (appSessionId: string) => summaries.has(appSessionId));
  t.mock.method(chats, 'open', async (...[input, bind]: Parameters<typeof chats.open>) => {
    const session = sessionSummary({
      appSessionId: `worker-${input.provider}`,
      provider: input.provider,
      modelId: input.modelId,
    });
    firstPrompts.set(session.appSessionId, await bind(session));
    summaries.set(session.appSessionId, session);
    return { session, receipt: { status: 'accepted', settled: Promise.resolve() } };
  });
  t.mock.method(chats, 'deliver', async (appSessionId: string, prompt: string) => {
    followUps.set(appSessionId, prompt);
    return { status: 'accepted', settled: Promise.resolve() };
  });
  await callLead('update_plan', {
    ...plan,
    tasks: providers.map((harness, index) => ({ ...plan.tasks[index], harness })),
  });
  for (const [index, provider] of providers.entries()) {
    const task = `T${index + 1}`;
    const appSessionId = `worker-${provider}`;
    await callLead('start_agent', { ...start, task });
    const brief = (await projects.readFile(id, `tasks/${task}/BRIEF.md`)).content;
    assert.equal(firstPrompts.get(appSessionId), brief);
    await callLead('message_agent', { task, sender: 'lead', text: 'Run the check.' });
    assert.equal(followUps.get(appSessionId), 'From the lead:\n\nRun the check.');
    await callLead('message_agent', { task, sender: 'user', text: 'Keep the examples.' });
    assert.match(
      followUps.get(appSessionId) ?? '',
      /^Forwarded from project chat \(user message [^)]+\):\n\nKeep the examples\.$/,
    );
  }
});

test(
  'a free slot promotes a queued worker while ended and deleted workers retain their live port leases',
  { timeout: 15_000 },
  async (t) => {
    const { h, runtime, projects, id, historyLoaded, served, problems } = await projectRuntime();
    t.after(async () => {
      runtime.close();
      await h.dispose();
    });
    await initWorktreeRepo(h.home);
    const lead = new FakeFactorySession('lead', {}, h.calls);
    const workers = ['T1', 'T2', 'T3', 'T4', 'T5'].map(
      (id) => new FakeFactorySession(id, {}, h.calls),
    );
    h.runtime.createQueue.push(lead, ...workers);
    historyLoaded.resolve();
    await runtime.start();
    await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
    await lead.waitForPrompts(1);
    const leadServer = served.get('lead')?.server;
    assert.ok(leadServer);
    const callLead = toolCaller(leadServer);
    await callLead('update_plan', {
      ...plan,
      tasks: [...plan.tasks, { ...plan.tasks[0], id: 'T5' }].map((task) => ({
        ...task,
        harness: 'droid',
      })),
    });
    await callLead('start_agent', start);
    const firstServer = served.get('worker')?.server;
    assert.ok(firstServer);
    for (const task of ['T2', 'T3']) await callLead('start_agent', { ...start, task });
    for (const task of ['T4', 'T5'])
      assert.match(await callLead('start_agent', { ...start, task }), /"state":"queued"/);
    assert.equal(h.runtime.createCalls.length, 4);
    const queued = projects.leadRecord(id).tasks.find(({ id }) => id === 'T4');
    assert.equal(queued?.ports, '4130-4139');
    const brief = await projects.readFile(id, 'tasks/T4/BRIEF.md');
    await projects.writeFile(
      id,
      'tasks/T4/BRIEF.md',
      brief.content.replace('4130-4139', '65520-65529'),
      brief.version,
    );

    const waitForWorker = (taskId: string) =>
      new Promise<void>((resolve) => {
        const unsubscribe = projects.onChange((projectId) => {
          if (projectId !== id) return;
          const task = projects.find(id)?.tasks.find(({ id }) => id === taskId);
          if (task?.state === 'working' && !task.pendingStart) {
            unsubscribe();
            resolve();
          }
        });
      });
    const fourth = waitForWorker('T4');
    await toolCaller(firstServer)('report', { status: 'done', message: 'T1 done' });
    await fourth;
    assert.match(workers[3].prompts[0] ?? '', /^ports: 4130-4139$/m);
    assert.equal(h.runtime.createCalls.at(-1)?.extraEnv?.DROIDEX_PORT_RANGE, queued?.ports);
    assert.ok(h.manager.isSessionLive('T1'));

    const contender = new PortRanges(join(h.home, 'port-leases'));
    const firstRange = { start: 4100, end: 4109 };
    const thirdRange = { start: 4120, end: 4129 };
    assert.equal(await contender.reserve('first', firstRange), false);
    const stop = workers[0].deferNextClose();
    const closing = h.handle({ type: 'session.close', appSessionId: 'T1' });
    await stop.entered;
    try {
      assert.equal(await contender.reserve('first', firstRange), false);
    } finally {
      stop.resolve();
      await closing;
    }
    assert.equal(await contender.reserve('first', firstRange), true);

    const fifth = waitForWorker('T5');
    await callLead('interrupt_agent', { ...end, task: 'T2' });
    await fifth;
    assert.equal(h.runtime.createCalls.at(-1)?.extraEnv?.DROIDEX_PORT_RANGE, '4140-4149');
    await projects.delete(id);
    assert.equal(await contender.reserve('third', thirdRange), false);
    workers[2].nextCloseError = new Error('Provider close failed');
    await assert.rejects(
      h.handle({ type: 'session.close', appSessionId: 'T3' }),
      /Provider close failed/,
    );
    assert.equal(h.manager.isSessionLive('T3'), false);
    assert.equal(await contender.reserve('third', thirdRange), true);
    assert.deepEqual(problems, []);
  },
);

async function queuedWorker(t: test.TestContext, missingLaunch: boolean) {
  const fixture = await projectRuntime(['T1', 'T2', 'T3'].map((id) => ({ id, state: 'working' })));
  const { h, runtime, projects, id, historyLoaded, served } = fixture;
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  historyLoaded.resolve();
  await runtime.start();
  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  await lead.waitForPrompts(1);
  const server = served.get('lead')?.server;
  assert.ok(server);
  const call = toolCaller(server);
  await call('update_plan', {
    ...plan,
    tasks: [...plan.tasks, { ...plan.tasks[0], id: 'T5' }].map((task) => ({
      ...task,
      harness: 'droid',
    })),
  });
  if (missingLaunch) await projects.admitWorker(id, 'T4');
  const worker = new FakeFactorySession('worker', {}, h.calls);
  h.runtime.createQueue.push(worker);
  assert.match(await call('start_agent', { ...start, task: 'T5' }), /"state":"queued"/);
  const task = (taskId: string) => projects.find(id)?.tasks.find(({ id }) => id === taskId);
  return { ...fixture, call, task, worker };
}

test('a queued task without launch settings does not reserve a slot or prevent a fresh start', async (t) => {
  const { h, projects, id, task, call, worker } = await queuedWorker(t, true);
  await projects.releaseWorker(id, 'T1', 'done');
  await t.waitFor(() => assert.equal(task('T5')?.state, 'working'), { timeout: 1500 });
  await worker.waitForPrompts(1);
  assert.equal(task('T4')?.state, 'queued');

  const restarted = new FakeFactorySession('restarted', {}, h.calls);
  h.runtime.createQueue.push(restarted);
  await projects.releaseWorker(id, 'T2', 'done');
  assert.match(await call('start_agent', { ...start, task: 'T4' }), /"state":"working"/);
  await restarted.waitForPrompts(1);
});

test('a capacity notification during a refused promotion is not lost', async (t) => {
  const { h, runtime, projects, id, task, worker } = await queuedWorker(t, false);
  const chats = h.manager.chatLaunches;
  const entered = deferred();
  const refusal = deferred<null>();
  let attempts = 0;
  const mock = t.mock.method(chats, 'open', () => {
    // First refuse without a notification; the Project still has a slot.
    if (++attempts === 1) return Promise.resolve(null);
    mock.mock.restore();
    entered.resolve();
    return refusal.promise;
  });
  await projects.releaseWorker(id, 'T1', 'done');
  await t.waitFor(() => assert.equal(attempts, 2), { timeout: 1500 });
  await entered.promise;
  runtime.capacityChanged();
  refusal.resolve(null);
  await t.waitFor(() => assert.equal(task('T5')?.state, 'working'), { timeout: 1500 });
  await worker.waitForPrompts(1);
});

test('a failing queued worker launch does not spin on its own capacity notification', async (t) => {
  const { h, runtime, projects, id, problems } = await queuedWorker(t, false);
  const chats = h.manager.chatLaunches;
  let attempts = 0;
  t.mock.method(chats, 'open', () => {
    attempts += 1;
    runtime.capacityChanged();
    return Promise.reject(new Error('Harness unavailable'));
  });
  await projects.releaseWorker(id, 'T1', 'done');
  await t.waitFor(() => assert.equal(problems.length, 1), { timeout: 1500 });
  await t.waitFor(() => assert.equal(runtime['promoting'].has(id), false), { timeout: 1500 });
  await projects.readFile(id, 'TEAM.md');
  assert.equal(attempts, 1);
  assert.match(problems[0] ?? '', /Harness unavailable/);
});

test('an occupied saved port range after restart allocates a fresh range instead of stalling the queue', async (t) => {
  const { h, runtime, projects, id, task, worker } = await queuedWorker(t, false);
  const saved = task('T5')?.ports;
  assert.ok(saved);
  const [startText, endText] = saved.split('-');
  const savedRange = { start: Number(startText), end: Number(endText) };
  // Simulate restart: this runtime releases its in-memory lease while another owner takes the range.
  runtime['portRanges'].release(`${id}/T5`);
  const contender = new PortRanges(join(h.home, 'port-leases'));
  t.after(() => contender.release('other'));
  assert.equal(await contender.reserve('other', savedRange), true);

  await projects.releaseWorker(id, 'T1', 'done');
  await t.waitFor(() => assert.equal(task('T5')?.state, 'working'), { timeout: 1500 });
  await worker.waitForPrompts(1);
  assert.notEqual(task('T5')?.ports, saved);
  assert.equal(h.runtime.createCalls.at(-1)?.extraEnv?.DROIDEX_PORT_RANGE, task('T5')?.ports);
});

test('native worker interactions wake the lead once and retire unanswered deliveries when the request ends', async (t) => {
  const { h, runtime, projects, id } = await projectRuntime([
    { id: 'T1', state: 'working', workerAppSessionId: 'worker' },
  ]);
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  writeProviderConversation(h.home, 'worker', 'Worker');
  await h.manager.whenSessionsKnown();
  const question = {
    index: 0,
    question: 'Which example should I keep?',
    options: [{ label: 'First' }],
  };
  const flush = () => projects.readFile(id, 'TEAM.md');
  const inbox = () => projects.leadRecord(id).inbox;
  const worker = new FakeFactorySession('worker', {}, h.calls);
  const chat = {
    cwd: h.home,
    goal: '',
    interactionMode: 'auto',
    sessionPurpose: 'chat',
    autonomy: 'medium',
  } as const;
  h.runtime.loadQueue.set(worker.sessionId, [worker]);
  await h.handle({ type: 'session.resume', appSessionId: 'worker' });
  assert.ok(h.manager.liveRuntime('worker'));
  assert.equal(h.manager.sessionSummary('worker')?.projectTools, 'worker-1');
  const interactions = h.manager['interactions'].interactionsFor({ id: 'worker' });
  const multi = interactions.requestQuestion([question, { ...question, index: 1 }]);
  await flush();
  assert.deepEqual(inbox(), []);
  interactions.cancelPending();
  await multi;
  const pending = interactions.requestQuestion([question]);
  const requested = h.events.findLast((event) => event.type === 'question.requested');
  assert.ok(requested?.type === 'question.requested');
  runtime.observe(requested);
  await flush();
  const { requestId } = requested.question;
  assert.deepEqual(
    inbox().map(({ nativeRequest }) => nativeRequest?.requestId),
    [requestId],
  );
  assert.match(inbox()[0].text, /T1 is asking a question .*Which example/);
  assert.equal(projects.find(id)?.tasks[0]?.pendingQuestion, undefined);
  await h.handle({
    type: 'question.respond',
    appSessionId: 'worker',
    requestId,
    cancelled: false,
    answers: [{ index: 0, question: question.question, selected: ['First'] }],
  });
  assert.equal((await pending).cancelled, false);
  await flush();
  assert.deepEqual(inbox(), []);

  const permission: PermissionRequest = {
    appSessionId: 'worker',
    requestId: 'native-approval',
    kind: 'exec',
    title: 'Run check',
    detail: 'pwd',
    canAlwaysAllow: false,
    raw: null,
  };
  const approval = interactions.requestApproval({ request: permission, confirmationType: 'exec' });
  runtime.observe({ type: 'approval.requested', request: permission });
  await flush();
  assert.deepEqual(
    inbox().map(({ nativeRequest }) => nativeRequest?.requestId),
    [permission.requestId],
  );
  assert.match(inbox()[0].text, /T1 is asking for permission .*Run check: pwd/);
  await h.handle({
    type: 'approval.respond',
    appSessionId: 'worker',
    requestId: permission.requestId,
    outcome: 'proceed_once',
  });
  assert.equal(await approval, 'proceed_once');
  await flush();
  assert.deepEqual(inbox(), []);
  assert.equal(
    runtime['leadToolPort'](id, { id: 'lead', isCurrent: () => true }).answeredRequest(
      'worker',
      permission.requestId,
    )?.by,
    'user',
  );

  const unclaimed = interactions.requestQuestion([question]);
  interactions.cancelPending();
  assert.equal((await unclaimed).cancelled, true);
  await flush();
  assert.deepEqual(inbox(), []);
  const claimed = interactions.requestQuestion([question]);
  const [wake] = await projects.claimLeadWake(id);
  assert.ok(wake);
  assert.match(wake.id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  const claimedRequest = wake.nativeRequest?.requestId;
  assert.ok(claimedRequest);
  await h.handle({
    type: 'question.respond',
    appSessionId: 'worker',
    requestId: claimedRequest,
    cancelled: false,
    answers: [{ index: 0, question: question.question, selected: ['First'] }],
  });
  assert.equal((await claimed).cancelled, false);
  await flush();
  assert.deepEqual(inbox(), []);
  await projects.settleLeadWake(id, [wake.id], false);
  assert.deepEqual(await projects.claimLeadWake(id), []);
  assert.equal(projects.leadRecord(id).goalWakes, 0);

  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  await h.create({ ...chat, title: 'Lead', clientRef: 'lead-test' });
  const leadApproval = interactions.requestApproval({
    request: { ...permission, requestId: 'lead-approval' },
    confirmationType: 'exec',
  });
  // Step 4 intentionally blocks the public tool until the request can be classified.
  await runtime['answerWorker'](
    'lead',
    'worker',
    'lead-approval',
    { decision: 'allow' },
    () => true,
  );
  assert.equal(await leadApproval, 'proceed_once');
  await flush();
  assert.deepEqual(inbox(), []);

  // A provider that closes without individual cancellation events still
  // invalidates every request tied to that worker chat.
  for (const requestId of ['closing-approval-1', 'closing-approval-2'])
    runtime.observe({ type: 'approval.requested', request: { ...permission, requestId } });
  await flush();
  assert.equal(inbox().length, 2);
  await h.handle({ type: 'session.close', appSessionId: 'worker' });
  await flush();
  assert.deepEqual(inbox(), []);
});

test('a started worker missing from history after a restart keeps its start for the user to check', async (t) => {
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime([
    {
      id: 'T1',
      state: 'working',
      workerAppSessionId: 'worker-T1',
      assignmentId: 'assignment-1',
      ports: '54170-54179',
      pendingStart: { previous: { state: 'planned' }, briefVersion: 'v1' },
    },
  ]);
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  await new ProjectFolder(join(h.home, 'projects')).restore(
    id,
    'tasks/T1/BRIEF.md',
    '# T1: Edited\nports: 4200-4209\n',
  );
  historyLoaded.resolve();
  await runtime.start();
  const worker = await runtime.serve({ id: 'worker-T1', isCurrent: () => true });
  const use = await worker?.retainWorkerPorts?.();
  assert.ok(use);
  assert.deepEqual(use.extraEnv, {
    DROIDEX_PORT_RANGE: '54170-54179',
    DROIDEX_PORT_START: '54170',
    DROIDEX_PORT_END: '54179',
  });
  use.release();
  const record = projects.find(id);
  assert.equal(record?.tasks[0]?.workerAppSessionId, 'worker-T1');
  assert.ok(record?.tasks[0]?.pendingStart);
  assert.deepEqual(
    record.waiting.map(({ kind, taskId }) => ({ kind, taskId })),
    [{ kind: 'failure', taskId: 'T1' }],
  );
});
