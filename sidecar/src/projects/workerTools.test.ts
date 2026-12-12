import assert from 'node:assert/strict';
import { rename, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { project, toolCaller } from '../testing/leadToolFixture.js';
import { parseHandoff } from './formats.js';
import { ProjectFolder } from './projectFolder.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { ProjectStore } from './projectStore.js';
import type { WorkerToolPort } from './workerTools.js';

const handoff = 'tasks/T1/HANDOFF.md';
const done = { status: 'done', message: 'T1 done\nAll tests pass.' };
const ask = { kind: 'choice', question: 'Which database?', options: ['Postgres', 'MySQL'] };
const start = { task: 'T1', task_text: 'First brief', may_touch: [] };

async function workers(t: TestContext) {
  const p = await project(t);
  const tasks = ['T1', 'T2'].map((id) => ({
    id,
    title: `Build ${id}`,
    owner: 'builder',
    harness: 'codex',
    order: 1,
    done_when: 'Tests pass',
    assumptions: [],
  }));
  await p.call('update_plan', { reason: 'Divide the work', tasks });
  await p.call('start_agent', start);
  await p.call('start_agent', { ...start, task: 'T2', task_text: 'Private second brief' });
  function bind(taskId: string, service = p.service) {
    const task = service.leadRecord(p.id).tasks.find((task) => task.id === taskId);
    assert.ok(task?.workerAppSessionId && task.assignmentId);
    const { workerAppSessionId: appSessionId, assignmentId } = task;
    const port: WorkerToolPort = {
      currentAttempt: () => ({ appSessionId, assignmentId, harness: 'codex' }),
    };
    const server = createProjectMcpServer(
      { projectId: p.id, role: 'worker', taskId },
      service,
      port,
    );
    return { call: toolCaller(server), port };
  }
  const first = bind('T1');
  return { ...p, first: first.call, workerPort: first.port, second: bind('T2').call, bind };
}

test('a quiet handoff preserves omitted fields and cannot change the heading, status or another task', async (t) => {
  const { first, second, call, id, service, read } = await workers(t);
  await first('report', { ...done, task: 'T2' }, /^task: omit this field/);
  await first('report', { status: 'working', updated: 'fake' }, /^updated:/);
  await first('report', {
    status: 'working',
    summary: 'Started\nstatus: done',
    tried_and_dropped: 'Old API',
    check: 'Unit tests',
    decisions: 'Keep CLI',
    changed: 'commands',
    gotchas: 'Watch CRLF',
  });
  const result = await first('report', { status: 'done', left: 'Review', changed: '' });
  const file = await read(handoff);
  assert.deepEqual(JSON.parse(result), {
    handoff_path: handoff,
    handoff_version: file.version,
    sent: false,
    next: 'Keep working.',
  });
  assert.match(
    file.content,
    /^# T1 handoff\nstatus: done\nupdated: .+, by the builder \(Codex\)\n/,
  );
  const parsed = parseHandoff(file.content, 'T1');
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.value, {
    status: 'done',
    updated: parsed.value.updated,
    check: 'Unit tests',
    summary: 'Started\nstatus: done',
    'tried and dropped': 'Old API',
    decisions: 'Keep CLI',
    changed: '',
    gotchas: 'Watch CRLF',
    left: 'Review',
  });
  const record = service.leadRecord(id);
  assert.equal(record.tasks[0].state, 'working');
  assert.ok(record.tasks[0].handoffUpdatedAt);
  assert.deepEqual(record.inbox, []);
  await call(
    'read_handoff',
    { task: 'T2' },
    /^T2 has no HANDOFF.md yet. Its worker writes it with report.$/,
  );
  await second('report', { status: 'working', summary: 'Private second handoff' });
  const all = await first('read_team', { file: 'all' });
  assert.match(all, /First brief/);
  assert.doesNotMatch(all, /Private second|tasks\/T1\/HANDOFF|tasks\/T2/);
  await first('read_team', { file: 'brief', task: 'T2' }, /^task:/);
  await first('read_team', { file: '../tasks/T2/BRIEF.md' }, /^file:/);
});

test('a redirected task directory cannot expose a different brief or receive a report', async (t) => {
  const { root, id, first, read, service } = await workers(t);
  const directory = join(root, id, 'tasks/T1');
  await rename(directory, `${directory}-old`);
  await symlink('T2', directory, 'dir');
  await first('read_team', { file: 'brief' }, /must not link/);
  await first('report', done, /must not link/);
  await assert.rejects(read('tasks/T2/HANDOFF.md'), /does not exist/);
  assert.deepEqual(service.leadRecord(id).inbox, []);
});

test('report validates the sending task, message, required question, summary and field limits before writing', async (t) => {
  const { first, service, id } = await workers(t);
  const refuse = (input: Record<string, unknown>, reason: RegExp) => first('report', input, reason);
  await refuse({ ...done, message: 'T2 done' }, /^This report names T2, but your task is T1\.$/);
  await refuse({ ...done, message: 'T1 done\n2\n3\n4\n5\n6\n7' }, /7 lines; keep it to 6/);
  await refuse(
    { ...done, status: 'blocked' },
    /^Your report says done but status is blocked. Make them match.$/,
  );
  await refuse(
    { ...done, status: 'working' },
    /^A report message needs done, blocked, needs input or stopped/,
  );
  await refuse(
    { status: 'needs input', message: 'T1 needs input' },
    /^A needs input report has a "needs:/,
  );
  await refuse(
    { status: 'needs input', question: ' ' },
    /^status needs input needs a question, with its options\.$/,
  );
  await refuse({ ...done, summary: '1\r\n2\n3\r4' }, /^summary:/);
  await refuse(
    { ...done, decisions: '𠮷'.repeat(2300) },
    /^decisions is 2,300 characters; keep it under 1,500\.$/,
  );
  await refuse({ ...done, message: 'x'.repeat(1201) }, /^message is 1,201/);
  await first('ask', { ...ask, options: ['a', 'b', 'c', 'd', 'e'] }, /^options:/);
  await first('ask', { ...ask, options: ['x'.repeat(61)] }, /^options\.0:/);
  await first('write_note', { title: 'OK', text: 'x'.repeat(4001) }, /^text: 4,001/);
  assert.deepEqual(service.leadRecord(id).inbox, []);
  assert.ok(!(await service.files(id)).some(({ path }) => path === handoff));
});

test('only sent reports update state, with one wake each and no slot for done or stopped', async (t) => {
  const { first, second, call, id, open, read } = await workers(t);
  await first('report', { status: 'blocked', message: 'T1 blocked' });
  await second('report', {
    status: 'needs input',
    question: 'What now?',
    message: 'T2 needs input\nneeds: What now?',
  });
  assert.match(await call('list_agents', {}), /"running":2/);
  assert.deepEqual(JSON.parse(await first('report', done)), {
    handoff_path: handoff,
    handoff_version: (await read(handoff)).version,
    sent: true,
    next: "Stop here; the lead's reply arrives as your next message.",
  });
  await second('report', { status: 'stopped', message: 'T2 stopped' });
  const saved = (await open()).leadRecord(id);
  assert.deepEqual(
    saved.tasks.map((task) => task.state),
    ['done', 'paused'],
  );
  assert.deepEqual(
    saved.inbox.map(({ kind, text }) => [kind, text]),
    [
      ['report', 'T1 blocked'],
      ['report', 'T2 needs input\nneeds: What now?'],
      ['report', done.message],
      ['report', 'T2 stopped'],
    ],
  );
  const list = await call('list_agents', {});
  assert.match(list, /"running":0/);
  assert.match(list, /"last_report":"T1 done"/);
  await first('report', done, /no longer the worker/);
});

test('an end, a same-session restart, a moved plan or a removed task invalidates the old tools', async (t) => {
  const { id, service, read, first, call, bind, root } = await workers(t);
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Reassign' });
  await first('report', done, /no longer the worker/);
  await call('start_agent', start);
  await first('report', done, /no longer the worker/);
  await first('ask', ask, /no longer the worker/);
  const next = bind('T1').call;
  const plan = await read('PLAN.md');
  await service.writeFile(
    id,
    'PLAN.md',
    plan.content.replace('harness: codex', 'harness: droid'),
    plan.version,
  );
  await next('report', done, /no longer assigns/);
  await writeFile(join(root, id, 'PLAN.md'), plan.content.replaceAll('T1', 'T3'));
  await next('report', done, /no longer assigns/);
  await assert.rejects(read(handoff), /does not exist/);
  assert.deepEqual(service.leadRecord(id).inbox, []);
  await service.archive(id, true);
  await next('report', done, /^This Project was archived/);
  await service.delete(id);
  await next('read_team', { file: 'all' }, /^This Project was deleted/);
});

test('a failed save or revoked assignment rolls back a new or existing handoff and queues nothing', async (t) => {
  const { id, first, read, workerPort, open } = await workers(t);
  const failure = t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  await first('report', done, /Disk full/);
  await assert.rejects(read(handoff), /does not exist/);
  failure.mock.restore();
  await first('report', { status: 'working', summary: 'Before' });
  const before = await read(handoff);
  const save = ProjectStore.prototype.save;
  t.mock.method(
    ProjectStore.prototype,
    'save',
    function (this: ProjectStore, ...args: Parameters<typeof save>) {
      workerPort.currentAttempt = () => undefined;
      return save.apply(this, args);
    },
  );
  await first('report', done, /no longer the worker/);
  const reopened = await open();
  assert.deepEqual(await reopened.readFile(id, handoff), before);
  assert.deepEqual(reopened.leadRecord(id).inbox, []);
  assert.equal(reopened.read(id).tasks[0].state, 'working');
});

test('reopening finishes an interrupted rollback without making an old handoff look fresh', async (t) => {
  const { root, id, first, read, open } = await workers(t);
  await first('report', { status: 'working', summary: 'Before' });
  const before = await read(handoff);
  await utimes(join(root, id, handoff), 10, 10);
  const save = t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  const restore = t.mock.method(ProjectFolder.prototype, 'restore', async () => {
    throw new Error('Rollback interrupted');
  });
  await first('report', done, /Rollback interrupted/);
  save.mock.restore();
  restore.mock.restore();
  const reopened = await open();
  assert.deepEqual(await reopened.readFile(id, handoff), before);
  assert.equal(await reopened.handoffTime(id, 'T1'), 10000);
  assert.deepEqual(reopened.leadRecord(id).inbox, []);
  assert.equal(reopened.read(id).tasks[0].state, 'working');
});

test('a worker question survives restart, stays off the user strip and takes one answer as a lead message', async (t) => {
  const { id, first, bind, port, open, pullRequests, messages } = await workers(t);
  const result = await first('ask', ask);
  const service = await open();
  const { inbox, waiting, tasks } = service.leadRecord(id);
  const request = tasks[0].pendingQuestion;
  assert.ok(request && result.includes(request.requestId));
  assert.deepEqual(waiting, []);
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].kind, 'report');
  assert.ok(inbox[0].text.includes(request.requestId) && inbox[0].text.includes('Postgres'));
  const resumed = bind('T1', service).call;
  await resumed(
    'ask',
    ask,
    /^You already have a question waiting on the lead \(asked just now\)\.$/,
  );
  const lead = toolCaller(
    createProjectMcpServer({ role: 'lead', projectId: id }, service, port, pullRequests),
  );
  assert.ok((await lead('list_agents', {})).includes(request.requestId));
  const answer = { task: 'T1', request_id: request.requestId, option: 'MySQL' };
  await lead('answer_agent', { ...answer, task: 'T2' }, /has no request/);
  await lead('answer_agent', { ...answer, option: 'SQLite' }, /not one of the options/);
  const send = port.messageWorker;
  port.messageWorker = async () => {
    throw new Error('Worker busy');
  };
  await lead('answer_agent', answer, /Worker busy/);
  port.messageWorker = send;
  assert.match(await lead('answer_agent', answer), /"kind":"question","answered_by":"lead"/);
  await lead('answer_agent', answer, /has no request/);
  assert.deepEqual(messages, ['From the lead:\n\nMySQL']);
  assert.equal((await open()).leadRecord(id).tasks[0].pendingQuestion, undefined);
  await resumed('ask', { ...ask, kind: 'blocker', options: [] });
});

test('read_handoff reports newer commits and dirty work, clips content, and treats missing as stale', async (t) => {
  const { first, call, workers: active, service, id, read } = await workers(t);
  const worker = active.get('T1');
  assert.ok(worker);
  assert.match(await call('list_agents', {}), /"handoff_stale":true/);
  await first('report', { status: 'working', summary: 'Current' });
  const file = await read(handoff);
  const inspect = () => call('read_handoff', { task: 'T1' });
  const current = await inspect();
  assert.match(current, /"stale":false,"stale_reason":null/);
  const updated = await service.handoffTime(id, 'T1');
  assert.ok(updated);
  assert.ok(current.includes(new Date(updated).toISOString()));
  worker.lastCommitAt = updated + 1;
  assert.match(await inspect(), /"stale":true,.*last commit/);
  worker.lastCommitAt = updated;
  worker.lastUncommittedChangeAt = updated + 1;
  assert.match(await inspect(), /"stale":true,.*uncommitted change/);
  await service.writeFile(
    id,
    handoff,
    `${file.content}changed: ${'a'.repeat(17000)}`,
    file.version,
  );
  const result: { content: string } = JSON.parse(await inspect());
  assert.equal(result.content.length, 16000);
  assert.match(result.content, /\n\[Content cut to fit the limit\.\]$/);
});

test('notes stay under notes/, suffix collisions, count per task and return the newest twenty within both limits', async (t) => {
  const { first, second, read, root, id, service } = await workers(t);
  const note = { title: '../Build & test', text: '"'.repeat(4000) };
  assert.equal(await first('write_note', note), '{"path":"notes/build-test.md"}');
  const path = 'notes/build-test.md';
  assert.match((await read(path)).content, /^by T1 \(Codex\), .+\n\n/);
  await utimes(join(root, id, path), 1, 1);
  assert.equal(await second('write_note', note), '{"path":"notes/build-test-2.md"}');
  const long = { ...note, title: 'a'.repeat(80) };
  for (let i = 1; i < 20; i++) await first('write_note', long);
  await first('write_note', note, /^T1 has written 20 notes; put more detail in HANDOFF.md\.$/);
  const result = await second('read_team', { file: 'notes' });
  assert.ok(result.length <= 32000);
  const { files }: { files: { path: string; content: string }[] } = JSON.parse(result);
  assert.equal(files.length, 20);
  for (const entry of files) {
    assert.notEqual(entry.path, path);
    assert.match(entry.path, /^notes\/[a-z0-9-]{1,64}\.md$/);
    assert.ok(entry.content.length <= 4000);
    assert.match(entry.content, /\n\[Content cut to fit the limit\.\]$/);
  }
  assert.deepEqual(service.leadRecord(id).inbox, []);
});
