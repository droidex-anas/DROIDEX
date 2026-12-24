import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { SessionSummary } from '@droidex/protocol';
import { InitializeSessionResultSchema } from '@factory/droid-sdk';

import { git } from '../gitWorktrees.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import { PortRanges } from '../projects/portRanges.js';
import { ProjectRuntime } from '../projects/ProjectRuntime.js';
import { ProjectService } from '../projects/ProjectService.js';
import { ProjectStore } from '../projects/projectStore.js';
import type { ProjectSessions } from '../projects/sessions.js';
import type { ProjectTask } from '../projects/types.js';
import { deferred } from './deferred.js';
import { FakeFactorySession, type RecordedCall } from './fakeFactoryRuntime.js';
import { plan, start, testLimits, toolCaller } from './leadToolFixture.js';
import { createSessionManagerTestContext } from './sessionManagerTestContext.js';
import { sessionSummary } from './sessionSummaryFixture.js';

/**
 * A Project runtime over a real SessionManager, whose history loads when
 * `historyLoaded` resolves. `tasks` is what an earlier run left in the record.
 */
export async function projectRuntime(
  tasks: ProjectTask[] | ((cwd: string) => Promise<ProjectTask[]>) = [],
  harnessLimits = testLimits(),
  coalesceMs?: number,
) {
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
      async mayContinue(appSessionId, projectTools) {
        return (await observer.runtime?.mayContinue(appSessionId, projectTools)) ?? false;
      },
      refusedTurn(appSessionId, projectTools) {
        return observer.runtime?.refusedTurn(appSessionId, projectTools);
      },
      heardUser(appSessionId, text) {
        observer.runtime?.heardUser(appSessionId, text);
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
  await store.save([
    { ...record, tasks: typeof tasks === 'function' ? await tasks(h.home) : tasks },
  ]);
  const projects = await ProjectService.open(root, () => undefined);
  const runtime = new ProjectRuntime(
    projects,
    {
      chatLaunches: h.manager.chatLaunches,
      chatGeneration: (id) => h.manager.chatGeneration(id),
      projectInteractions: h.manager.projectInteractions,
      appendStoredStatus: (id, text) => h.manager.appendStoredStatus(id, text),
      altCatalog: (profile) => h.manager.altCatalog(profile),
      harnessLimits,
      handle: (command) => h.handle(command),
      retireSession: (id) => h.manager.retireSession(id),
      interruptProjectTurn: (id) => h.manager.interruptProjectTurn(id),
      answerQuestion: (...args) => h.manager.answerQuestion(...args),
      setChatModel: (...args) => h.manager.setChatModel(...args),
      turnsContinuedAtStart: () => h.manager.turnsContinuedAtStart(),
      whenSessionsKnown: () => historyLoaded.promise.then(() => h.manager.whenSessionsKnown()),
    },
    { view: () => Promise.reject(new Error('no pull requests here')) },
    (_projectId, message) => problems.push(message),
    new PortRanges(join(h.home, 'port-leases')),
    undefined,
    undefined,
    coalesceMs,
  );
  observer.runtime = runtime;
  return { h, runtime, projects, id, historyLoaded, problems, served };
}

export async function initWorktreeRepo(cwd: string) {
  await git(cwd, ['init', '-q']);
  const source = join(cwd, '.git', 'project-test-object');
  await writeFile(source, '');
  const tree = await git(cwd, ['hash-object', '-w', '-t', 'tree', source]);
  const author = 'Project Fixture <test@example.invalid> 1600000000 +0000';
  await writeFile(source, `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\nInitial tree\n`);
  const commit = await git(cwd, ['hash-object', '-w', '-t', 'commit', source]);
  await git(cwd, ['update-ref', 'HEAD', commit]);
}

export async function runningWorker(t: TestContext) {
  const { h, runtime, projects, id, historyLoaded, served, problems } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  await git(h.home, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
  const worker = new FakeFactorySession('worker', {}, h.calls);
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls), worker);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, 'Ship it', () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const call = toolCaller(lead);
  await call('update_plan', {
    ...plan,
    tasks: plan.tasks.slice(0, 2).map((task) => ({ ...task, harness: 'droid' })),
  });
  await call('start_agent', start);
  await worker.waitForPrompts(1);
  await h.waitForIdle();
  const record = () => projects.leadRecord(id);
  const appSessionId = record().tasks[0].workers[0].appSessionId;
  const server = served.get('worker')?.server;
  assert.ok(server && appSessionId);
  const flush = () => projects.readFile(id, 'TEAM.md');
  return {
    h,
    runtime,
    projects,
    id,
    problems,
    worker,
    call,
    record,
    appSessionId,
    server,
    served,
    flush,
  };
}

export async function leadWithLimits(t: TestContext, limits?: HarnessLimits) {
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
    tasks: plan.tasks.slice(0, 2).map((task) => ({ ...task, harness: 'droid' })),
  });
  return { call, h, projects, id };
}

export function altWorker(name: string, calls: RecordedCall[]) {
  const worker = new FakeFactorySession(name, {}, calls);
  worker.initResult = InitializeSessionResultSchema.parse({
    ...worker.initResult,
    availableModels: ['model-default', 'alt-only', 'z-configured'].map((id) => ({
      id,
      displayName: id,
      shortDisplayName: id,
      modelProvider: 'factory',
      supportedReasoningEfforts: [],
      defaultReasoningEffort: 'medium',
    })),
  });
  return worker;
}

export function mockWorkerChats(t: TestContext, chats: ProjectSessions) {
  const summaries = new Map<string, SessionSummary>();
  const firstPrompts = new Map<string, string>();
  const followUps = new Map<string, string>();
  const get = chats.get.bind(chats);
  t.mock.method(
    chats,
    'get',
    (appSessionId: string) => summaries.get(appSessionId) ?? get(appSessionId),
  );
  t.mock.method(chats, 'isLive', (appSessionId: string) => summaries.has(appSessionId));
  t.mock.method(chats, 'open', async (...[input, bind]: Parameters<typeof chats.open>) => {
    const session = sessionSummary({
      appSessionId: `worker-${input.provider}`,
      projectTools: 'worker-5',
      provider: input.provider,
      modelId: input.modelId,
    });
    firstPrompts.set(session.appSessionId, await bind(session));
    summaries.set(session.appSessionId, session);
    return { session, receipt: { status: 'accepted', settled: Promise.resolve() } };
  });
  t.mock.method(chats, 'deliver', (appSessionId: string, prompt: string) => {
    followUps.set(appSessionId, prompt);
    return Promise.resolve({ status: 'accepted', settled: Promise.resolve() });
  });
  return { summaries, firstPrompts, followUps };
}

export async function queuedWorker(t: TestContext, missingLaunch: boolean, limits?: HarnessLimits) {
  const fixture = await projectRuntime(
    Array.from({ length: missingLaunch ? 4 : 3 }, (_, i) => {
      const state = i === 3 ? 'queued' : 'working';
      return {
        id: `T${String(i + 1)}`,
        title: plan.tasks[i].title,
        state,
        workers: [{ id: `W${String(i + 1)}`, label: 'builder', harness: 'droid', state }],
      };
    }),
    limits,
  );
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
    tasks: [...plan.tasks, { ...plan.tasks[0], id: 'T5' }, { ...plan.tasks[0], id: 'T6' }].map(
      (task) => ({ ...task, harness: task.id === 'T6' ? 'devin' : 'droid' }),
    ),
  });
  const worker = new FakeFactorySession('worker', {}, h.calls);
  h.runtime.createQueue.push(worker);
  assert.match(await call('start_agent', { ...start, task: 'T5' }), /"state":"queued"/);
  const task = (taskId: string) =>
    projects.find(id)?.tasks.find(({ id }) => id === taskId)?.workers[0];
  return { ...fixture, call, task, worker };
}
