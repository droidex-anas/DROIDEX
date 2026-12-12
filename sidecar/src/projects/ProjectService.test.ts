import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ProjectEvent, ProjectView, ServerEvent } from '@droidex/protocol';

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
  const handle = createProjectCommandHandler(
    () => service,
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
  return { root, handle, events, snapshots, send, ok, create, read, restart };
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
    { id: 'T1', state: 'planned' },
    { id: 'T2', state: 'planned' },
  ]);
  assert.match((await p.read(id, 'LEAD.md')).content, /T2 Review, codex, planned/);

  p.restart();
  const read = await p.ok({ type: 'project.read', projectId: id });
  assert.ok(read.type === 'project.result');
  assert.deepEqual(
    read.project?.tasks.map((task) => task.id),
    ['T1', 'T2'],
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
