import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ProviderKind } from '@droidex/protocol';

import type { WorkerToolPort } from '../projects/workerTools.js';
import { LibraryService } from '../library/LibraryService.js';
import { HarnessLimits } from '../providers/harnessLimits.js';
import { storedDroidLogin } from './storedDroidLogin.js';
import type { UsageReading } from '../providers/session.js';
import type { LeadToolPort } from '../projects/leadTools.js';
import { ProjectService } from '../projects/ProjectService.js';
import { createProjectMcpServer } from '../projects/projectMcpServer.js';
import { ProjectStore } from '../projects/projectStore.js';
import type { PullRequestPort } from '../projects/pullRequests.js';
import type { ProjectTask } from '../projects/types.js';

export const goal = 'Ship the release notes';
export const user = '  Keep the examples.\nDo not push.  ';

export const tasks = ['T1', 'T2', 'T3', 'T4'].map((id) => ({
  id,
  title: `Build ${id}`,
  owner: 'builder',
  harness: 'codex',
  order: 1,
  done_when: 'Tests pass',
  assumptions: [],
}));
export const plan = { tasks, reason: 'Split the work' };
export const start = { task: 'T1', task_text: 'Implement the change', may_touch: ['docs/**'] };
export const end = { task: 'T1', mode: 'end', reason: 'Review' };

export async function enableAlt(t: TestContext, root: string) {
  const home = join(root, '.droid-alt-home');
  process.env.DROIDEX_ALT_HOME = home;
  t.after(() => {
    delete process.env.DROIDEX_ALT_HOME;
  });
  await mkdir(join(home, '.factory'), { recursive: true });
  await writeFile(join(home, '.factory', 'auth.v2.key'), '');
}

export function testLimits(
  usage: (provider: ProviderKind) => UsageReading | undefined = () => undefined,
  ready: (provider: ProviderKind) => boolean = () => true,
) {
  return new HarnessLimits(
    { limits: (provider) => Promise.resolve(usage(provider)) },
    ready,
    () => true,
    storedDroidLogin,
  );
}

export function projectLibrary(t: TestContext, root: string, port: LeadToolPort | WorkerToolPort) {
  const library = new LibraryService(root);
  t.after(() => {
    library.close();
  });
  port.library = library;
  return library;
}

export async function project(t: TestContext, initialTasks: ProjectTask[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'project-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = (publish: () => void = () => undefined) => ProjectService.open(root, publish);
  const published = t.mock.fn((): void => undefined);
  let service = await open(published);
  const { id } = await service.create({
    name: 'Release',
    goal,
    cwd: root,
    lead: { provider: 'claude' },
  });
  if (initialTasks.length) {
    await new ProjectStore(join(root, 'records.json')).save([
      { ...service.leadRecord(id), tasks: initialTasks },
    ]);
    service = await open(published);
  }
  type Worker = NonNullable<ReturnType<LeadToolPort['worker']>>;
  type WorktreeChanges = NonNullable<Awaited<ReturnType<LeadToolPort['workerChanges']>>>;
  const workers = new Map<string, Worker & WorktreeChanges>();
  const messages: string[] = [];
  const updates: string[] = [];
  const pullRequests: PullRequestPort = { view: () => Promise.resolve({ status: 'no-pr' }) };
  const limits = testLimits();
  const available = { readiness: 'ready' as const, defaultModel: 'test' };
  const port: LeadToolPort = {
    isCurrent: () => true,
    userMessages: () => [{ id: 'm1', text: user }],
    limits: (provider) => limits.read(provider),
    availability: () =>
      Promise.resolve({
        droid: available,
        claude: available,
        codex: available,
        devin: available,
        opencode: available,
      }),
    limit: () => Promise.resolve({ overLimit: false }),
    harness: () =>
      Promise.resolve({
        available: true,
        overLimit: false,
        models: [{ id: 'test', displayName: 'Test', alias: 'family', isCustom: false }],
        defaultModel: 'test',
      }),
    worker: (workerId) => workers.get(workerId),
    workerChanges: (worktree) =>
      Promise.resolve([...workers.values()].find((worker) => worker.worktree === worktree)),
    async startWorker({ workerId, harness, model, queue }, bind) {
      const branch = `projects/${workerId}`;
      const first = 5000 + Number(workerId.slice(1)) * 10;
      const workspace = {
        worktree: join(root, workerId),
        branch,
        ports: `${String(first)}-${String(first + 9)}`,
      };
      await mkdir(workspace.worktree, { recursive: true });
      const assignment = queue ? workspace : { ...workspace, appSessionId: `worker-${workerId}` };
      await bind(assignment);
      workers.set(workerId, {
        harness,
        model,
        branch,
        worktree: workspace.worktree,
        ports: workspace.ports,
        pending: [],
        activity: queue ? 'stopped' : 'idle',
      });
      return assignment;
    },
    messageWorker(_, message) {
      messages.push(message);
      return Promise.resolve('now');
    },
    answeredRequest: () => undefined,
    answerWorker: () => undefined,
    interruptWorker(appSessionId, mode) {
      if (mode === 'end') {
        for (const [workerId, worker] of workers) {
          if (appSessionId === `worker-${workerId}`) worker.activity = 'stopped';
        }
      }
      return Promise.resolve();
    },
    hasTranscript: () => Promise.resolve(false),
    rescue: () => Promise.reject(new Error('This fixture runs no rescue.')),
    updatesThisWake: () => updates.length,
    postUpdate: (_, text) => {
      updates.push(text);
      return Date.now();
    },
  };
  const server = createProjectMcpServer(
    { projectId: id, role: 'lead' },
    service,
    port,
    pullRequests,
  );
  const call = toolCaller(server);
  const read = (path: string) => service.readFile(id, path);
  return {
    root,
    id,
    service,
    open,
    published,
    port,
    pullRequests,
    workers,
    messages,
    server,
    call,
    read,
  };
}

export function toolCaller(server: ReturnType<typeof createProjectMcpServer>) {
  return async function call(name: string, input: Record<string, unknown>, refusal?: RegExp) {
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
  };
}
