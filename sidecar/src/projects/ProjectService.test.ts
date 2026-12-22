import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs, { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ProjectEvent, ProjectView, ServerEvent } from '@droidex/protocol';

import { git } from '../gitWorktrees.js';
import { initWorktreeRepo } from '../testing/projectRuntimeFixture.js';
import { createProjectCommandHandler } from './bridge.js';
import { ProjectService } from './ProjectService.js';
import { ProjectStore } from './projectStore.js';

/** The bridge over a ProjectService in a temporary profile, as the window reaches it. */
async function projects(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'droidex-projects-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const events: ServerEvent[] = [];
  const snapshots: ProjectView[][] = [];
  const open = () => ProjectService.open(join(root, 'projects'), (list) => snapshots.push(list));
  let service = open();
  // These Projects have no workers, so nothing here opens a gate.
  const runtime = {
    answerGate: () => Promise.reject(new Error('No gates in these tests.')),
    answerFailure: () => Promise.reject(new Error('No failure choices in these tests.')),
    recordAnswer: () => undefined,
    // These leads have no chat, so a new lead always waits for its next wake.
    setLead: (...args: Parameters<ProjectService['setLead']>) =>
      service.then((projects) => projects.setLead(...args)),
    archive: (...args: Parameters<ProjectService['archive']>) =>
      service.then((projects) => projects.archive(...args)),
    delete: (projectId: string) => service.then((projects) => projects.delete(projectId)),
  };
  const handle = createProjectCommandHandler(
    () => service.then((projects) => ({ projects, runtime })),
    (event) => events.push(event),
  );
  let next = 0;
  async function send(command: Record<string, unknown>): Promise<ProjectEvent> {
    const requestId = `r${String((next += 1))}`;
    assert.equal(await handle({ requestId, ...command }), true);
    const event = events.at(-1);
    assert.ok(event && 'requestId' in event && event.requestId === requestId);
    return event as ProjectEvent;
  }
  async function ok(command: Record<string, unknown>) {
    const reply = await send(command);
    if (!('ok' in reply) || !reply.ok) assert.fail(JSON.stringify(reply));
    return reply;
  }
  async function create(name = 'Release') {
    const reply = await ok({
      type: 'project.create',
      name,
      goal: 'Ship the release notes',
      cwd: root,
      lead: { provider: 'droid' },
    });
    assert.ok(reply.type === 'project.result' && reply.project);
    return reply.project;
  }
  async function read(projectId: string, path: string) {
    const reply = await ok({ type: 'project.file.read', projectId, path });
    assert.ok(reply.type === 'project.file.result');
    return reply;
  }
  const restart = () => {
    service = open();
  };
  return {
    root,
    handle,
    events,
    snapshots,
    send,
    ok,
    create,
    read,
    restart,
    service: () => service,
  };
}

const PLAN = [
  '# PLAN',
  'goal: Ship the release notes',
  '## T1: Draft',
  'owner: writer',
  'harness: claude',
  'order: 1',
  'done when: a draft exists',
  'assumptions: none',
  '## T2: Review',
  'owner: reviewer',
  'harness: codex',
  'order: 2',
  'reviews: T1',
  'done when: the review is answered',
  'assumptions: none',
  '',
].join('\n');

test('a new Project gets a folder with TEAM.md and LEAD.md and is published', async (t) => {
  const p = await projects(t);
  const project = await p.create();
  assert.equal(project.name, 'Release');
  assert.deepEqual(project.tasks, []);
  assert.deepEqual(
    p.snapshots.at(-1)?.map((view) => view.id),
    [project.id],
  );
  const files = await p.ok({ type: 'project.files.list', projectId: project.id });
  assert.ok(files.type === 'project.files.result');
  assert.deepEqual(
    files.files.map((file) => file.path),
    ['LEAD.md', 'TEAM.md'],
  );
  assert.match((await p.read(project.id, 'LEAD.md')).content, /^# LEAD: Release\nstatus: planning/);
});

test('a Project in a Git repository runs on its own integration branch; another folder is used as it is', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-projects-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  const plain = join(root, 'plain');
  await mkdir(repo);
  await mkdir(plain);
  await initWorktreeRepo(repo);
  const service = await ProjectService.open(join(root, 'projects'), () => undefined);
  const create = (cwd: string) =>
    service.create({ name: 'Release 2.4', goal: 'Ship it', cwd, lead: { provider: 'droid' } });

  const first = await create(repo);
  const second = await create(repo);
  for (const [project, branch] of [
    [first, 'integration/release-2.4'],
    [second, 'integration/release-2.4-2'],
  ] as const) {
    assert.equal(service.find(project.id)?.integrationBranch, branch);
    assert.notEqual(project.cwd, repo);
    assert.equal(await git(project.cwd, ['branch', '--show-current']), branch);
    assert.equal(
      await git(project.cwd, ['rev-parse', 'HEAD']),
      await git(repo, ['rev-parse', 'HEAD']),
    );
  }

  const fromWorktree = await create(first.cwd);
  assert.ok(!fromWorktree.cwd.startsWith(first.cwd), 'a worktree never sits inside another');

  const outside = await create(plain);
  assert.equal(outside.cwd, plain);
  assert.equal(service.find(outside.id)?.integrationBranch, undefined);
});

test('the window reads the plan, messages the lead and answers what waits on the user', async (t) => {
  const p = await projects(t);
  const project = await p.create();
  const none = await p.ok({ type: 'project.plan.read', projectId: project.id });
  assert.ok(none.type === 'project.plan.result');
  assert.equal(none.plan, null);
  await p.ok({ type: 'project.file.write', projectId: project.id, path: 'PLAN.md', content: PLAN });
  const read = await p.ok({ type: 'project.plan.read', projectId: project.id });
  assert.ok(read.type === 'project.plan.result');
  assert.deepEqual(
    read.plan?.tasks.map((task) => [task.id, task.title, task.harness, task.reviews]),
    [
      ['T1', 'Draft', 'claude', undefined],
      ['T2', 'Review', 'codex', 'T1'],
    ],
  );

  const service = await p.service();
  const { waitingId } = await service.askQuestion(
    project.id,
    'Ship today?',
    ['Yes', 'No'],
    'T1',
    () => undefined,
  );
  assert.deepEqual(
    p.snapshots.at(-1)?.[0]?.waiting.map((item) => [item.text, item.options]),
    [['Ship today?', ['Yes', 'No']]],
  );
  await p.ok({ type: 'project.answer', projectId: project.id, waitingId, answer: 'Yes' });
  assert.deepEqual(p.snapshots.at(-1)?.[0]?.waiting, []);
  const again = await p.send({
    type: 'project.answer',
    projectId: project.id,
    waitingId,
    answer: 'No',
  });
  assert.ok(again.type === 'project.result' && !again.ok);
  await p.ok({ type: 'project.message', projectId: project.id, text: 'Add a changelog too.' });
  assert.deepEqual(
    service.find(project.id)?.inbox.map((wake) => wake.text),
    [
      'Ship the release notes',
      'You asked: Ship today?\nThe user answered: Yes',
      'Add a changelog too.',
    ],
  );
});

test('an answer is never lost with its question, whichever save fails', async (t) => {
  for (const savesBeforeFailure of [0, 1]) {
    const p = await projects(t);
    const { id } = await p.create();
    await p.ok({ type: 'project.file.write', projectId: id, path: 'PLAN.md', content: PLAN });
    const service = await p.service();
    const { waitingId } = await service.askQuestion(id, 'Ship today?', ['Yes'], 'T1', () => {});
    const save = ProjectStore.prototype.save;
    let saves = 0;
    const failure = t.mock.method(
      ProjectStore.prototype,
      'save',
      function (this: ProjectStore, ...args: Parameters<typeof save>) {
        if (saves++ === savesBeforeFailure) return Promise.reject(new Error('Disk full'));
        return save.apply(this, args);
      },
    );
    await p.send({ type: 'project.answer', projectId: id, waitingId, answer: 'Yes' });
    failure.mock.restore();
    p.restart();
    const saved = (await p.service()).find(id);
    const waiting = saved?.waiting.some((item) => item.id === waitingId);
    const answered = saved?.inbox.some((wake) => wake.text.endsWith('The user answered: Yes'));
    assert.equal(waiting, !answered);
    if (waiting) {
      assert.equal(saved?.tasks[0].state, 'waiting on you');
      await p.ok({ type: 'project.answer', projectId: id, waitingId, answer: 'Yes' });
      assert.deepEqual((await p.service()).find(id)?.waiting, []);
    }
  }
});

test('LEAD.md reflects queued wakes before delivery', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const service = await p.service();
  await service.queueWake(id, { kind: 'report', text: 'Ready' });
  assert.deepEqual(
    service.leadRecord(id).inbox.map((wake) => wake.kind),
    ['message', 'report'],
  );
  assert.match((await p.read(id, 'LEAD.md')).content, /^inbox: 2$/m);
});

test('settling a delivered batch publishes the remaining inbox count in LEAD.md', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const service = await p.service();
  await service.queueWake(id, { kind: 'report', text: 'First' });
  const batch = await service.claimLeadWake(id);
  await service.queueWake(id, { kind: 'report', text: 'Second' });
  await service.settleLeadWake(
    id,
    batch.map((wake) => wake.id),
  );
  assert.match((await p.read(id, 'LEAD.md')).content, /^inbox: 1$/m);
  const remaining = await service.claimLeadWake(id);
  await service.settleLeadWake(
    id,
    remaining.map((wake) => wake.id),
  );
  assert.match((await p.read(id, 'LEAD.md')).content, /^inbox: 0$/m);
});

test('Project records load with old wake-cap data removed and other state intact', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const service = await p.service();
  await service.askQuestion(id, 'Ship?', ['Yes', 'No'], undefined, () => {});
  const path = join(p.root, 'projects', 'records.json');
  const store = new ProjectStore(path);
  const [record] = await store.load();
  const cap = {
    id: 'old-cap',
    kind: 'wake-cap',
    text: 'Continue or stop?',
    options: ['Continue', 'Stop'],
    createdAt: record.createdAt,
  };
  await writeFile(
    path,
    JSON.stringify([{ ...record, goalWakes: 10, waiting: [...record.waiting, cap] }]),
  );
  assert.deepEqual(await store.load(), [record]);
});

test('a Project needs a name, a goal and a folder that exists', async (t) => {
  const p = await projects(t);
  const base = {
    type: 'project.create',
    name: 'x',
    goal: 'y',
    cwd: p.root,
    lead: { provider: 'droid' },
  };
  for (const [change, error] of [
    [{ name: '  ' }, /needs a name/],
    [{ goal: '' }, /needs a goal/],
    [{ cwd: 'relative/path' }, /is not a folder/],
    [{ cwd: join(p.root, 'missing') }, /is not a folder/],
  ] as const) {
    const reply = await p.send({ ...base, ...change });
    assert.ok('ok' in reply && !reply.ok && reply.type === 'project.result');
    assert.match(reply.error, error);
  }
  assert.deepEqual(p.snapshots, []);
});

test('PLAN.md sets the tasks of the record and LEAD.md, and both survive a restart', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  await p.ok({ type: 'project.file.write', projectId: id, path: 'PLAN.md', content: PLAN });
  assert.deepEqual(p.snapshots.at(-1)?.[0]?.tasks, [
    { id: 'T1', title: 'Draft', state: 'planned', workers: [] },
    { id: 'T2', title: 'Review', state: 'planned', workers: [] },
  ]);
  assert.match((await p.read(id, 'LEAD.md')).content, /T2 Review, codex, planned/);

  p.restart();
  const read = await p.ok({ type: 'project.read', projectId: id });
  assert.ok(read.type === 'project.result');
  assert.deepEqual(
    read.project?.tasks.map((task) => task.id),
    ['T1', 'T2'],
  );
  assert.deepEqual(
    read.project?.tasks.map((task) => task.title),
    ['Draft', 'Review'],
  );
});

test('a failed record save restores the previous plan or its absence', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const write = { type: 'project.file.write', projectId: id, path: 'PLAN.md', content: PLAN };
  const failSave = async () => {
    throw new Error('Disk full');
  };
  const failure = t.mock.method(ProjectStore.prototype, 'save', failSave);
  const initial = await p.send(write);
  assert.ok('error' in initial && initial.error === 'Disk full');
  assert.equal(existsSync(join(p.root, 'projects', id, 'PLAN.md')), false);
  failure.mock.restore();
  await p.ok(write);
  const { version } = await p.read(id, 'PLAN.md');
  t.mock.method(ProjectStore.prototype, 'save', failSave);
  const edit = await p.send({ ...write, baseVersion: version, content: PLAN.replace('T2', 'T3') });
  assert.ok('error' in edit && edit.error === 'Disk full');
  p.restart();
  assert.equal((await p.read(id, 'PLAN.md')).content, PLAN);
  const saved = await p.ok({ type: 'project.read', projectId: id });
  assert.ok(saved.type === 'project.result' && saved.project?.tasks[1].id === 'T2');
});

test('a replacement lead never sees a question appear after taking over', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const root = join(p.root, 'projects');
  const records = join(root, 'records.json');
  const store = new ProjectStore(records);
  let atHandoff: ReturnType<typeof store.load> | undefined;
  const service = await ProjectService.open(root, () => {});
  const open = fs.open;
  const pending = t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    const file = await open(...args);
    if (String(args[0]).startsWith(`${records}.`) && args[1] === 'wx') {
      const close = file.close.bind(file);
      file.close = async () => {
        await close();
        atHandoff = store.load();
        await atHandoff;
      };
    }
    return file;
  });
  syncBuiltinESMExports();
  t.after(() => {
    pending.mock.restore();
    syncBuiltinESMExports();
  });
  await assert.rejects(
    service.askQuestion(id, 'Ship?', ['Yes', 'No'], undefined, () => {
      if (atHandoff !== undefined) throw new Error('Lead replaced');
    }),
    /Lead replaced/,
  );
  assert.ok(atHandoff, 'The replacement took over after the record was staged');
  assert.deepEqual((await atHandoff)[0].waiting, []);
  assert.deepEqual((await store.load())[0].waiting, []);
});

test('saving a pull request keeps a rename and question queued ahead of it', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const store = new ProjectStore(join(p.root, 'projects', 'records.json'));
  const [record] = await store.load();
  record.tasks = [
    {
      id: 'T1',
      state: 'working',
      workers: [{ id: 'W1', label: 'builder', harness: 'claude', state: 'working' }],
    },
  ];
  await store.save([record]);
  const service = await ProjectService.open(join(p.root, 'projects'), () => {});
  const version = await service.writeFile(id, 'PLAN.md', PLAN);
  const url = 'https://example.org/repo/pull/42';
  const current = () => {};
  await Promise.all([
    service.rename(id, 'Launch'),
    service.askQuestion(id, 'Ship?', ['Yes', 'No'], 'T1', current),
    service.recordPullRequest(
      id,
      service.leadRecord(id).tasks[0].workers[0],
      version,
      url,
      current,
    ),
  ]);
  const saved = service.leadRecord(id);
  assert.equal(saved.name, 'Launch');
  assert.equal(saved.waiting[0].text, 'Ship?');
  assert.equal(saved.tasks[0].state, 'waiting on you');
  assert.equal(saved.tasks[0].workers[0].pullRequestUrl, url);
});

test('the project store loads a worker with the retired checkout-sharing field', async (t) => {
  const p = await projects(t);
  await p.create();
  const path = join(p.root, 'projects', 'records.json');
  const store = new ProjectStore(path);
  const [record] = await store.load();
  const worker = { id: 'W2', label: 'reviewer', harness: 'claude', state: 'done' };
  const tasks = [
    { id: 'T1', state: 'working', workers: [{ ...worker, sharedWorktreeFrom: 'W1' }] },
  ];
  await writeFile(path, JSON.stringify([{ ...record, tasks }]));
  const [loaded] = await store.load();
  assert.deepEqual(loaded.tasks[0].workers, [worker]);
});

test('reopening recovers a first or changed plan and keeps the worker through an answer', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const root = join(p.root, 'projects');
  const path = join(root, id, 'PLAN.md');
  const open = () => ProjectService.open(root, () => {});
  await writeFile(path, PLAN);
  const first = await open();
  assert.deepEqual(
    first.read(id).tasks.map((task) => task.id),
    ['T1', 'T2'],
  );
  assert.match((await first.readFile(id, 'LEAD.md')).content, /T2 Review, codex, planned/);

  const store = new ProjectStore(join(root, 'records.json'));
  const [record] = await store.load();
  record.tasks[0] = {
    id: 'T1',
    state: 'working',
    workers: [
      {
        id: 'W1',
        label: 'builder',
        harness: 'claude',
        state: 'working',
        appSessionId: 'writer',
        assignmentId: 'draft',
      },
    ],
  };
  await store.save([record]);
  const working = await open();
  const { waitingId } = await working.askQuestion(id, 'Ship?', ['Yes', 'No'], 'T1', () => {});
  await writeFile(path, PLAN.replace('T2', 'T3'));
  const changed = await open();
  assert.deepEqual(changed.read(id).tasks, [
    {
      id: 'T1',
      title: 'Draft',
      state: 'waiting on you',
      workers: [
        {
          id: 'W1',
          title: 'Draft',
          label: 'builder',
          harness: 'claude',
          state: 'working',
          appSessionId: 'writer',
        },
      ],
    },
    { id: 'T3', title: 'Review', state: 'planned', workers: [] },
  ]);
  assert.match((await changed.readFile(id, 'LEAD.md')).content, /T3 Review, codex, planned/);
  await changed.answer(id, waitingId, 'Yes');
  assert.equal(changed.read(id).tasks[0].state, 'working');
});

test('a derived LEAD refresh failure does not refuse a committed plan', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const lead = join(p.root, 'projects', id, 'LEAD.md');
  await rm(lead);
  await mkdir(lead);
  await p.ok({ type: 'project.file.write', projectId: id, path: 'PLAN.md', content: PLAN });
  p.restart();
  const saved = await p.ok({ type: 'project.read', projectId: id });
  assert.ok(saved.type === 'project.result' && saved.project?.tasks.length === 2);
  await rm(lead, { recursive: true });
  await p.ok({ type: 'project.rename', projectId: id, name: 'Launch' });
  assert.match((await p.read(id, 'LEAD.md')).content, /T2 Review, codex, planned/);
});

test('a refused PLAN.md changes neither the file nor the record', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const reply = await p.send({
    type: 'project.file.write',
    projectId: id,
    path: 'PLAN.md',
    content: PLAN.replace('harness: codex', 'harness: claude'),
  });
  assert.ok('ok' in reply && !reply.ok && reply.type === 'project.file.result');
  assert.match(reply.error, /review runs on another harness/);
  const read = await p.send({ type: 'project.file.read', projectId: id, path: 'PLAN.md' });
  assert.ok('ok' in read && !read.ok);
});

test('rename retitles LEAD.md; archive sets and clears archivedAt', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  await p.ok({ type: 'project.rename', projectId: id, name: '  Launch  ' });
  assert.match((await p.read(id, 'LEAD.md')).content, /^# LEAD: Launch\n/);

  const archived = await p.ok({ type: 'project.archive', projectId: id, archived: true });
  assert.ok(archived.type === 'project.result' && archived.project?.archivedAt !== undefined);
  const restored = await p.ok({ type: 'project.archive', projectId: id, archived: false });
  assert.ok(restored.type === 'project.result' && restored.project);
  assert.equal('archivedAt' in restored.project, false);
});

test('a changed lead harness leads from a new chat, and a start opened for the old one does not bind', async (t) => {
  const p = await projects(t);
  const { id } = await p.create();
  const service = await p.service();
  await service.bindLead(id, 'lead-1', { provider: 'droid' });

  const same = await p.ok({ type: 'project.lead.set', projectId: id, lead: { provider: 'droid' } });
  assert.ok(same.type === 'project.result');
  assert.equal(same.project?.lead.appSessionId, 'lead-1');

  const changed = await p.ok({
    type: 'project.lead.set',
    projectId: id,
    lead: { provider: 'claude', modelId: 'opus' },
  });
  assert.ok(changed.type === 'project.result');
  assert.deepEqual(changed.project?.lead, { provider: 'claude', modelId: 'opus' });
  assert.deepEqual(changed.project?.earlierLeads, [{ provider: 'droid', appSessionId: 'lead-1' }]);

  await assert.rejects(
    service.bindLead(id, 'stale', { provider: 'droid' }),
    /lead changed while its chat was starting/,
  );
  await service.bindLead(id, 'lead-2', { provider: 'claude', modelId: 'opus' });
  assert.equal(service.find(id)?.lead.appSessionId, 'lead-2');
  assert.equal(service.find(id)?.earlierLeads?.length, 1);
});

test('delete removes the record and its folder, and later commands say it is gone', async (t) => {
  const p = await projects(t);
  const kept = await p.create('Kept');
  const { id } = await p.create();
  await p.ok({ type: 'project.delete', projectId: id });
  assert.equal(existsSync(join(p.root, 'projects', id)), false);
  assert.deepEqual(
    p.snapshots.at(-1)?.map((view) => view.id),
    [kept.id],
  );
  const stored = JSON.parse(await readFile(join(p.root, 'projects', 'records.json'), 'utf8'));
  assert.deepEqual(
    stored.map((record: { id: string }) => record.id),
    [kept.id],
  );
  const reply = await p.send({ type: 'project.read', projectId: id });
  assert.ok('ok' in reply && !reply.ok);
  assert.match(reply.error, /no longer exists/);
});

test('a resent request gets its first reply; a reused request id with other arguments is refused', async (t) => {
  const p = await projects(t);
  const command = {
    type: 'project.create',
    requestId: 'same',
    name: 'Once',
    goal: 'g',
    cwd: p.root,
    lead: { provider: 'droid' },
  };
  await p.handle(command);
  await p.handle(command);
  const [first, second] = p.events;
  assert.deepEqual(first, second);
  assert.equal(p.snapshots.at(-1)?.length, 1);

  await p.handle({ ...command, name: 'Twice' });
  assert.deepEqual(p.events.at(-1), {
    type: 'project.result',
    requestId: 'same',
    ok: false,
    error: 'Request identity was reused with different arguments.',
  });
});

test('an invalid command gets a failure of its own result type, or an error without a request id', async (t) => {
  const p = await projects(t);
  await p.handle({ type: 'project.file.read', requestId: 'bad', projectId: 'p' });
  assert.deepEqual(p.events.at(-1), {
    type: 'project.file.result',
    requestId: 'bad',
    ok: false,
    error: 'Invalid Projects command.',
  });
  await p.handle({ type: 'project.delete' });
  assert.deepEqual(p.events.at(-1), {
    type: 'error',
    code: 'project.invalid_command',
    message: 'Invalid Projects command.',
  });
  assert.equal(await p.handle({ type: 'session.list' }), false);
});
