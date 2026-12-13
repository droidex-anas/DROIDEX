import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { git } from '../gitWorktrees.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import { PortRanges } from '../projects/portRanges.js';
import { ProjectRuntime } from '../projects/ProjectRuntime.js';
import { ProjectService } from '../projects/ProjectService.js';
import { ProjectStore } from '../projects/projectStore.js';
import type { ProjectTask } from '../projects/types.js';
import { deferred } from './deferred.js';
import { FakeFactorySession } from './fakeFactoryRuntime.js';
import { plan, start, testLimits, toolCaller } from './leadToolFixture.js';
import { createSessionManagerTestContext } from './sessionManagerTestContext.js';

/**
 * A Project runtime over a real SessionManager, whose history loads when
 * `historyLoaded` resolves. `tasks` is what an earlier run left in the record.
 */
export async function projectRuntime(tasks: ProjectTask[] = [], harnessLimits = testLimits()) {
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
      altModels: (profile) => h.manager.altModels(profile),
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

export async function queuedWorker(t: TestContext, missingLaunch: boolean, limits?: HarnessLimits) {
  const fixture = await projectRuntime(
    ['T1', 'T2', 'T3'].map((id) => ({ id, state: 'working' })),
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
