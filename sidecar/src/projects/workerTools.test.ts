import assert from 'node:assert/strict';
import fs, { rename, symlink, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { project, projectLibrary, tasks, toolCaller } from '../testing/leadToolFixture.js';
import { parseHandoff } from './formats.js';
import { WAKE_CAP } from './ProjectService.js';
import { ProjectFolder } from './projectFolder.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { ProjectStore } from './projectStore.js';
import type { WorkerToolPort } from './workerTools.js';

const handoff = 'tasks/T1/workers/W1/HANDOFF.md';
const done = { status: 'done', message: 'T1 done\nAll tests pass.' };
const ask = { kind: 'choice', question: 'Which database?', options: ['Postgres', 'MySQL'] };
const start = { task: 'T1', task_text: 'First brief', may_touch: [] };

async function workers(t: TestContext, taskCount = 2) {
  const p = await project(t);
  await p.call('update_plan', { reason: 'Divide the work', tasks: tasks.slice(0, taskCount) });
  await p.call('start_agent', start);
  await p.call('start_agent', { ...start, task: 'T2', task_text: 'Private second brief' });
  function bind(taskId: string, service = p.service) {
    const task = service.leadRecord(p.id).tasks.find((task) => task.id === taskId)?.workers[0];
    assert.ok(task?.appSessionId && task.assignmentId);
    const { appSessionId, assignmentId } = task;
    const port: WorkerToolPort = {
      currentAttempt: () => ({ appSessionId, assignmentId, harness: 'codex', modelId: 'active' }),
    };
    const role = { projectId: p.id, role: 'worker', taskId, workerId: task.id } as const;
    return { call: toolCaller(createProjectMcpServer(role, service, port)), port };
  }
  const first = bind('T1');
  return { ...p, first: first.call, workerPort: first.port, second: bind('T2').call, bind };
}

test('library_add saves inline and worktree deliverables with the assigned worker and task provenance', async (t) => {
  const { first, workerPort, id, root } = await workers(t);
  const library = projectLibrary(t, root, workerPort);
  const input = { title: ' Notes ', kind: 'doc', tags: ['release'], note: 'Reviewed' };
  const result = JSON.parse(await first('library_add', { ...input, content: 'First draft' }));
  const { artifact, versions, content } = library.readArtifact(result.id);
  assert.deepEqual(result, { id: artifact.id, title: 'Notes' });
  assert.equal(content, 'First draft');
  assert.equal(artifact.projectId, id);
  assert.equal(artifact.projectTitle, 'Release');
  assert.equal(artifact.threadTitle, 'T1: Build T1');
  assert.equal(artifact.authorKind, 'agent');
  assert.equal(artifact.appSessionId, 'worker-W1');
  assert.equal(artifact.provider, 'codex');
  assert.equal(artifact.modelId, 'active');
  assert.deepEqual(artifact.tags, input.tags);
  assert.equal(versions[0].note, input.note);
  await writeFile(join(root, 'W1', 'notes.md'), 'Final draft');
  // The save must have the verified bytes even when it cannot reopen the path.
  workerPort.library = {
    saveArtifact: (input) => library.saveArtifact({ ...input, sourcePath: undefined }),
  };
  const file = JSON.parse(await first('library_add', { ...input, path: 'notes.md' }));
  assert.equal(library.readArtifact(file.id).content, 'Final draft');
});

test('library_add refuses ambiguous sources and paths outside the worker checkout', async (t) => {
  const { first, workerPort, root } = await workers(t);
  const library = projectLibrary(t, root, workerPort);
  const input = { title: 'Notes', kind: 'doc' };
  const oneSource = /^Give content or path, not both\.$/;
  await first('library_add', input, oneSource);
  await first('library_add', { ...input, content: '', path: 'notes.md' }, oneSource);
  await first('library_add', { ...input, content: '', projectId: 'other' }, /omit this field/);
  await first('library_add', { ...input, kind: 'design', content: 'Draft' }, /^kind:/);
  const outside = join(root, 'outside.md');
  await writeFile(outside, 'Other notes');
  await symlink(outside, join(root, 'W1', 'link.md'));
  for (const path of ['../outside.md', outside, 'link.md'])
    await first('library_add', { ...input, path }, /^path must be inside your worktree\.$/);
  await first('library_add', { ...input, path: 'missing.md' }, /does not exist/);
  await first('library_add', { ...input, path: '.' }, /must be a regular file/);
  assert.deepEqual(library.searchArtifacts(), []);
});

const step = {
  kind: 'deploy',
  what: 'ship version 2',
  command: 'vercel --prod',
  why: 'Release day',
};

test('request_gate validates the step and waits for the user alone, once per worker', async (t) => {
  const { first, service, id, open } = await workers(t);
  await first('request_gate', { ...step, kind: 'open-pr' }, /^kind:/);
  for (const [field, limit] of [
    ['what', 300],
    ['why', 300],
    ['command', 500],
  ] as const) {
    await first('request_gate', { ...step, [field]: ' \t' }, /^.+: Give non-blank text/);
    await first('request_gate', { ...step, [field]: 'x'.repeat(limit + 1) }, /the limit is/);
  }
  assert.deepEqual(service.leadRecord(id).waiting, []);
  const result = await first('request_gate', step);
  await first('request_gate', step, /^You already have a step waiting on the user\.$/);
  const { tasks, waiting, inbox } = (await open()).leadRecord(id);
  assert.equal(waiting.length, 1);
  const [item] = waiting;
  assert.deepEqual(JSON.parse(result), {
    waiting_id: item.id,
    next: "Stop here; the user's decision arrives as your next message.",
  });
  assert.equal(item.kind, 'gate');
  assert.equal(item.taskId, 'T1');
  assert.equal(
    item.text,
    'T1/W1 wants to deploy: ship version 2\nCommand: vercel --prod\nWhy: Release day',
  );
  assert.deepEqual(item.options, ['Approve', 'Deny']);
  assert.equal(tasks[0].state, 'waiting on you');
  assert.equal(tasks[0].workers[0].resumeState, 'working');
  assert.deepEqual(inbox, []);
  // The renderer sees the item, never the approver's identity or the step behind it.
  assert.deepEqual(Object.keys(service.read(id).waiting[0]).sort(), [
    'createdAt',
    'id',
    'kind',
    'options',
    'taskId',
    'text',
    'workerId',
  ]);
});

test('restart drops live permission gates but keeps an explicit request for the same assignment', async (t) => {
  const { second, service, id, open } = await workers(t);
  const [task] = service.leadRecord(id).tasks;
  await service.openPromptGate(id, task.id, task.workers[0], 'request', 'unreadable', 'Tool');
  await second('request_gate', step);
  assert.equal(service.leadRecord(id).waiting.length, 2);
  const restarted = (await open()).leadRecord(id);
  assert.deepEqual(
    restarted.tasks.map((item) => item.state),
    ['working', 'waiting on you'],
  );
  assert.deepEqual(
    restarted.waiting.map((item) => item.taskId),
    ['T2'],
  );
});

test('only the final gate or question releases the task, in either order', async (t) => {
  const { first, service, id } = await workers(t);
  const record = () => service.leadRecord(id);
  for (const gateFirst of [true, false]) {
    const question = await service.askQuestion(id, 'Which?', ['A', 'B'], 'T1', () => undefined);
    await first('request_gate', {
      kind: 'change-goal',
      what: 'change scope',
      why: 'New requirements',
    });
    assert.deepEqual(
      record().waiting.map((item) => item.kind),
      ['gate', 'question'],
    );
    const gateId = record().waiting[0].id;
    const answerGate = () => service.answerGate(id, gateId, 'Deny', () => Promise.resolve(true));
    const answerQuestion = () => service.answer(id, question.waitingId, 'A');
    await (gateFirst ? answerGate() : answerQuestion());
    assert.equal(record().tasks[0].state, 'waiting on you');
    await (gateFirst ? answerQuestion() : answerGate());
    assert.equal(record().tasks[0].state, 'working');
    assert.equal(record().tasks[0].workers[0].resumeState, undefined);
  }
});

test('a failed delivery restores the gate and revokes only the new grant before retry', async (t) => {
  const { first, service, id, open } = await workers(t);
  await first('request_gate', step);
  const [{ id: waitingId }] = service.leadRecord(id).waiting;
  await assert.rejects(
    service.answerGate(
      id,
      waitingId,
      'Approve',
      async () => {
        const { tasks, waiting } = (await open()).leadRecord(id);
        assert.deepEqual(waiting, []);
        assert.equal(tasks[0].state, 'working');
        assert.equal(tasks[0].workers[0].commandGrants?.[0].command, step.command);
        throw new Error('delivery failed');
      },
      () => '/work',
    ),
    /delivery failed/,
  );
  const restored = (await open()).leadRecord(id);
  assert.equal(restored.waiting[0]?.id, waitingId);
  assert.equal(restored.tasks[0].workers[0].commandGrants, undefined);
  await assert.rejects(
    service.answerGate(id, waitingId, 'Deny', async () => false),
    /cancelled/,
  );
  assert.equal(service.leadRecord(id).waiting[0]?.id, waitingId);
  await service.answerGate(
    id,
    waitingId,
    'Approve',
    async () => true,
    () => '/work',
  );
  await first('report', done);
  assert.equal((await open()).leadRecord(id).tasks[0].workers[0].commandGrants, undefined);
});

test('a failed answer never replaces a newer gate or revokes an unrelated approval', async (t) => {
  const { first, service, id, open } = await workers(t);
  const answer = (deliver: () => Promise<boolean>) =>
    service.answerGate(id, service.leadRecord(id).waiting[0].id, 'Approve', deliver, () => '/work');
  await first('request_gate', step);
  await answer(async () => true);
  await first('request_gate', { ...step, command: 'npm publish' });
  await assert.rejects(
    answer(async () => {
      await first('request_gate', { ...step, command: 'git push' });
      return false;
    }),
    /cancelled/,
  );
  const { waiting, tasks } = (await open()).leadRecord(id);
  assert.equal(waiting.length, 1);
  assert.match(waiting[0].text, /git push/);
  assert.deepEqual(
    tasks[0].workers[0].commandGrants?.map(({ command }) => command),
    [step.command],
  );
});

test('failed delivery of a ninth approval restores all eight grants in order', async (t) => {
  const { first, service, id, open } = await workers(t);
  const answer = (delivered: boolean) =>
    service.answerGate(
      id,
      service.leadRecord(id).waiting[0].id,
      'Approve',
      async () => delivered,
      () => '/work',
    );
  for (let i = 0; i < 8; i++) {
    await first('request_gate', { ...step, command: `vercel deploy ${i}` });
    await answer(true);
  }
  const grants = service.leadRecord(id).tasks[0].workers[0].commandGrants;
  assert.equal(grants?.length, 8);
  await first('request_gate', step);
  await assert.rejects(answer(false), /cancelled/);
  assert.deepEqual((await open()).leadRecord(id).tasks[0].workers[0].commandGrants, grants);
});

test('only the eight newest unexpired grants survive a restart', async (t) => {
  const { first, service, id, open } = await workers(t);
  const commands = Array.from({ length: 9 }, (_, i) => 'vercel deploy ' + i);
  for (const command of commands) {
    await first('request_gate', { ...step, command });
    const [gate] = service.leadRecord(id).waiting;
    await service.answerGate(
      id,
      gate.id,
      'Approve',
      async () => true,
      () => '/work',
    );
  }
  const [task] = (await open()).leadRecord(id).tasks;
  assert.deepEqual(
    task.workers[0].commandGrants?.map(({ command }) => command),
    commands.slice(1),
  );
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 30 * 60_000);
  assert.equal((await open()).leadRecord(id).tasks[0].workers[0].commandGrants, undefined);
});

test('a terminal report or release drops gates but preserves outstanding lead questions', async (t) => {
  const { first, second, service, id } = await workers(t);
  await first('request_gate', step);
  await second('request_gate', step);
  const q = await service.askQuestion(id, 'Which?', ['A', 'B'], 'T1', () => undefined);
  await first('report', done);
  await service.releaseWorker(id, 'W2', 'paused');
  assert.deepEqual(
    service.leadRecord(id).waiting.map((item) => item.id),
    [q.waitingId],
  );
  assert.equal(service.leadRecord(id).tasks[0].state, 'waiting on you');
  await service.answer(id, q.waitingId, 'A');
  assert.deepEqual(
    service.leadRecord(id).tasks.map((task) => task.state),
    ['working', 'paused'],
  );
});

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
  const result = await first('report', { status: 'working', left: 'Review', changed: '' });
  const file = await read(handoff);
  assert.deepEqual(JSON.parse(result), {
    handoff_path: handoff,
    handoff_version: file.version,
    sent: false,
    next: 'Keep working.',
  });
  assert.match(
    file.content,
    /^# T1 handoff\nstatus: working\nupdated: .+, by the builder \(Codex\)\n/,
  );
  const parsed = parseHandoff(file.content, 'T1');
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.value, {
    status: 'working',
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
  assert.ok(record.tasks[0].workers[0].handoffUpdatedAt);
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

test('report validates task, status, required question and field limits before writing', async (t) => {
  const { first, service, id } = await workers(t);
  const refuse = (input: Record<string, unknown>, reason: RegExp) => first('report', input, reason);
  await refuse({ ...done, message: 'T2 done' }, /^This report names T2, but your task is T1\.$/);
  await refuse({ ...done, message: 'T1 blocked' }, /says blocked but status is done/);
  const mismatch = /^Your report says done but status is blocked. Make them match.$/;
  await refuse({ ...done, status: 'blocked' }, mismatch);
  const invalid = /^A report message needs done, blocked, needs input or stopped/;
  await refuse({ ...done, status: 'working' }, invalid);
  const missing = /^status needs input needs a question, with its options\.$/;
  const input = { status: 'needs input' };
  await refuse(input, missing);
  await refuse({ ...input, question: ' ' }, missing);
  for (const message of ['T1 needs input', 'I finished the build.', 'Ready.\nneeds:   '])
    await refuse({ ...input, message }, missing);
  const tooLong = /^decisions is 2,300 characters; keep it under 1,500\.$/;
  await refuse({ ...done, decisions: '𠮷'.repeat(2300) }, tooLong);
  await refuse({ ...done, message: 'x'.repeat(1201) }, /^message is 1,201/);
  await first('ask', { ...ask, options: ['a', 'b', 'c', 'd', 'e'] }, /^options:/);
  await first('ask', { ...ask, options: ['x'.repeat(61)] }, /^options\.0:/);
  await first('write_note', { title: 'OK', text: 'x'.repeat(4001) }, /^text: 4,001/);
  assert.deepEqual(service.leadRecord(id).inbox, []);
  assert.ok(!(await service.files(id)).some(({ path }) => path === handoff));
});

test('only sent reports update state, with one wake each and no slot for done or stopped', async (t) => {
  const { first, second, call, id, open, read } = await workers(t);
  const blocked = await first('report', { status: 'blocked', message: 'T1 blocked' });
  assert.match(blocked, /the lead's reply arrives as your next message/);
  await second('report', { status: 'needs input', question: 'What now?', message: 'Ready.' });
  await first('report', { status: 'needs input', question: 'Which branch?' });
  await second('report', { status: 'needs input', message: 'Ready.\nneeds: Deploy now?' });
  assert.match(await call('list_agents', {}), /"running":2/);
  const message = 'Fixed the build.\n2\n3\n4\n5\n6\nTests pass.';
  const completion = { status: 'done', message, summary: '1\r\n2\n3\r4' };
  assert.deepEqual(JSON.parse(await first('report', completion)), {
    handoff_path: handoff,
    handoff_version: (await read(handoff)).version,
    sent: true,
    next: 'Stop here; the lead has your report.',
  });
  const parsed = parseHandoff((await read(handoff)).content, 'T1');
  assert.ok(parsed.ok && parsed.value.status === 'done');
  assert.equal(parsed.value.summary, '1\n2\n3 4');
  const stopped = await second('report', { status: 'stopped', message: 'T2 stopped' });
  assert.match(stopped, /"next":"Stop here; the lead has your report\."/);
  assert.match((await read('LEAD.md')).content, /T2 Build T2, codex, paused,/);
  const reopened = await open();
  const { tasks: saved, inbox } = reopened.leadRecord(id);
  assert.equal(saved[0].workers[0].state, 'done');
  assert.equal(saved[0].workers[0].lastReport, 'T1 done');
  assert.deepEqual(
    saved.map((task) => task.state),
    ['working', 'paused'],
  );
  // The renderer orders sibling workers' reports by when each was sent.
  assert.ok(reopened.read(id).tasks[0].workers[0].reportedAt);
  assert.ok(inbox.every(({ kind }) => kind === 'report'));
  assert.deepEqual(
    inbox.map(({ text }) => text),
    [
      'T1 (W1, builder, Codex) reported blocked: T1 blocked',
      'T2 (W2, builder, Codex) reported needs input: T2 needs input\nReady.\nneeds: What now?',
      'T1 (W1, builder, Codex) reported needs input: T1 needs input\nneeds: Which branch?',
      'T2 (W2, builder, Codex) reported needs input: T2 needs input\nReady.\nneeds: Deploy now?',
      'T1 (W1, builder, Codex) reported done: T1 done\nFixed the build.\n2\n3\n4\n5 6 Tests pass.',
      'T2 (W2, builder, Codex) reported stopped: T2 stopped',
    ],
  );
  const list = await call('list_agents', {});
  assert.match(list, /"running":0/);
  assert.match(list, /"last_report":"T1 done"/);
  await first('report', done, /no longer the worker/);
});

test('a terminal report refreshes LEAD.md and signals the next queued worker', async (t) => {
  const { first, call, id, service, read } = await workers(t, 4);
  await call('start_agent', { ...start, task: 'T3' });
  await call('start_agent', { ...start, task: 'T4' });
  assert.deepEqual(service.readyQueuedWorkers(id), []);
  const ready: string[] = [];
  service.onChange((projectId) => ready.push(...service.readyQueuedWorkers(projectId)));
  await first('report', done);
  assert.deepEqual(ready, ['W4']);
  assert.match((await read('LEAD.md')).content, /T1 Build T1, codex, working,/);
});

test('a provisional worker cannot use tools before its launch is confirmed', async (t) => {
  const { port, call, bind, service, id } = await workers(t, 3);
  const launch = port.startWorker;
  port.startWorker = async (input, reserve) => {
    await launch(input, reserve);
    const worker = bind('T3').call;
    await worker('read_team', { file: 'brief' }, /still starting/);
    await worker('write_note', { title: 'Note', text: 'Draft' }, /still starting/);
    await worker('ask', ask, /still starting/);
    await worker('report', { status: 'done', message: 'T3 done' }, /still starting/);
    throw new Error('Launch cancelled');
  };
  await call('start_agent', { ...start, task: 'T3' }, /Launch cancelled/);
  const record = service.leadRecord(id);
  assert.deepEqual(record.inbox, []);
  assert.equal(await service.readHandoff(id, 'T3', 'W3'), undefined);
  assert.deepEqual(record.tasks[2], { id: 'T3', title: 'Build T3', state: 'planned', workers: [] });
});

test('an end, a same-session restart, or a removed task invalidates the old tools', async (t) => {
  const { id, service, read, first, call, bind, root } = await workers(t);
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Reassign' });
  await first('report', done, /no longer the worker/);
  await call('start_agent', { ...start, worker: 'W1' });
  await first('report', done, /no longer the worker/);
  await first('ask', ask, /no longer the worker/);
  const next = bind('T1').call;
  const plan = await read('PLAN.md');
  const moved = plan.content.replace('harness: codex', 'harness: droid');
  const needsTap = /Changing its harness needs the user's tap/;
  await assert.rejects(service.writeFile(id, 'PLAN.md', moved, plan.version), needsTap);
  await writeFile(join(root, id, 'PLAN.md'), moved);
  await next('read_team', { file: 'plan' });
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
  assert.equal(await reopened.handoffTime(id, 'T1', 'W1'), 10000);
  assert.deepEqual(reopened.leadRecord(id).inbox, []);
  assert.equal(reopened.read(id).tasks[0].state, 'working');
});

test('a failed rollback timestamp leaves the failed handoff in place for recovery', async (t) => {
  const { root, id, first, read, open } = await workers(t);
  await first('report', { status: 'working', summary: 'Before' });
  const before = await read(handoff);
  await utimes(join(root, id, handoff), 10, 10);
  const save = t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  const timestamp = t.mock.method(fs, 'utimes', async () => {
    throw new Error('Cannot set timestamp');
  });
  syncBuiltinESMExports();
  try {
    await first('report', done, /Cannot set timestamp/);
    assert.match((await read(handoff)).content, /^status: done$/m);
  } finally {
    timestamp.mock.restore();
    syncBuiltinESMExports();
    save.mock.restore();
  }
  const reopened = await open();
  assert.deepEqual(await reopened.readFile(id, handoff), before);
  assert.equal(await reopened.handoffTime(id, 'T1', 'W1'), 10000);
});

test('the first report retry uses the restored handoff as its base', async (t) => {
  const { first, read } = await workers(t);
  await first('report', { status: 'working', summary: 'Before' });
  const save = t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  const restore = t.mock.method(ProjectFolder.prototype, 'restore', async () => {
    throw new Error('Rollback interrupted');
  });
  await first('report', { ...done, summary: 'Abandoned' }, /Rollback interrupted/);
  assert.match((await read(handoff)).content, /summary: Abandoned/);
  save.mock.restore();
  restore.mock.restore();
  await first('report', { ...done, left: 'Review' });
  assert.match((await read(handoff)).content, /summary: Before/);
});

test('a second report cannot replace an unresolved handoff rollback', async (t) => {
  const { first, second, id, service, read } = await workers(t);
  const save = t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  const restore = t.mock.method(ProjectFolder.prototype, 'restore', async () => {
    throw new Error('Rollback interrupted');
  });
  await first('report', done, /Rollback interrupted/);
  save.mock.restore();
  const report = { status: 'done', message: 'T2 done' };
  await second('report', report, /Rollback interrupted/);
  await assert.rejects(service.readHandoff(id, 'T2', 'W2'), /Rollback interrupted/);
  await assert.rejects(read('tasks/T2/HANDOFF.md'), /does not exist/);
  assert.deepEqual(service.leadRecord(id).inbox, []);
  restore.mock.restore();
  await second('report', report);
  await assert.rejects(read(handoff), /does not exist/);
  const { inbox } = service.leadRecord(id);
  assert.deepEqual(
    inbox.map((wake) => wake.text),
    ['T2 (W2, builder, Codex) reported done: T2 done'],
  );
});

test('a full inbox refuses reports and questions without committing either edit', async (t) => {
  const { first, service, id } = await workers(t);
  for (let i = 0; i < 100; i++) await service.queueWake(id, { kind: 'report', text: 'Update' });
  await first('report', done, /100 wakes waiting/);
  await first('ask', ask, /100 wakes waiting/);
  assert.equal(await service.readHandoff(id, 'T1', 'W1'), undefined);
  const { tasks } = service.leadRecord(id);
  assert.equal(tasks[0].state, 'working');
  assert.equal(tasks[0].workers[0].pendingQuestion, undefined);
  await first('report', { status: 'working' });
  await service.queueWake(id, { kind: 'message', text: 'From the user' });
  assert.equal(service.leadRecord(id).inbox.length, 101);
});

test('a terminal report withdraws the worker question from the lead inbox', async (t) => {
  const { first, second, service, id } = await workers(t);
  await first('ask', ask);
  await second('ask', ask);
  const [firstTask, secondTask] = service.leadRecord(id).tasks;
  assert.ok(firstTask.workers[0].pendingQuestion && secondTask.workers[0].pendingQuestion);
  const queued = await service.claimLeadWake(id);
  assert.equal(queued.length, 2);
  await first('report', done);
  const { inbox, tasks } = service.leadRecord(id);
  assert.equal(tasks[0].workers[0].pendingQuestion, undefined);
  assert.deepEqual(tasks[1].workers[0].pendingQuestion, secondTask.workers[0].pendingQuestion);
  assert.deepEqual(
    inbox.map(({ text }) => text),
    [queued[1].text, `T1 (W1, builder, Codex) reported done: ${done.message}`],
  );
});

test('Stop cancels only worker questions whose wakes were still held', async (t) => {
  const { first, second, service, id, open, bind } = await workers(t);
  await first('ask', ask);
  const delivered = service.leadRecord(id).tasks[0].workers[0].pendingQuestion;
  assert.ok(delivered);
  for (let i = 0; i < WAKE_CAP; i++) {
    if (i > 0) await service.queueWake(id, { kind: 'report', text: 'Update' });
    const wakes = await service.claimLeadWake(id);
    await service.settleLeadWake(
      id,
      wakes.map((wake) => wake.id),
    );
  }
  await second('ask', ask);
  assert.deepEqual(await service.claimLeadWake(id), []);
  await service.stopGoal(id);
  const resumed = await open();
  const record = resumed.leadRecord(id);
  assert.deepEqual(record.inbox, []);
  assert.deepEqual(record.tasks[0].workers[0].pendingQuestion, delivered);
  assert.equal(record.tasks[1].workers[0].pendingQuestion, undefined);
  await bind('T2', resumed).call('ask', ask);
});

test('Stop keeps a claimed worker question answerable before wake settlement', async (t) => {
  const { first, call, service, id, messages } = await workers(t);
  await first('ask', ask);
  const request = service.leadRecord(id).tasks[0].workers[0].pendingQuestion;
  assert.ok(request);
  const claimed = await service.claimLeadWake(id);
  assert.deepEqual(
    claimed.map((wake) => wake.id),
    [request.requestId],
  );
  await service.stopGoal(id);
  await call('answer_agent', { task: 'T1', request_id: request.requestId, option: 'MySQL' });
  await service.settleLeadWake(id, [request.requestId]);
  assert.deepEqual(messages, ['From the lead:\n\nMySQL']);
  assert.deepEqual(service.leadRecord(id).inbox, []);

  await first('ask', ask);
  const declined = await service.claimLeadWake(id);
  assert.equal(declined.length, 1);
  await service.settleLeadWake(id, [declined[0].id], false);
  await service.stopGoal(id);
  assert.equal(service.leadRecord(id).tasks[0].workers[0].pendingQuestion, undefined);
});

test('archiving drops queued questions so workers can ask again after unarchiving', async (t) => {
  const { first, second, service, id } = await workers(t);
  await first('ask', ask);
  await second('ask', ask);
  await service.archive(id, true);
  await service.archive(id, false);
  assert.deepEqual(service.leadRecord(id).inbox, []);
  await first('ask', ask);
  await second('ask', ask);
  assert.equal(service.leadRecord(id).inbox.length, 2);
});

test('retrying an answer after a record save failure does not send it twice', async (t) => {
  const { first, call, service, id, open, messages } = await workers(t);
  await first('ask', ask);
  const request = service.leadRecord(id).tasks[0].workers[0].pendingQuestion;
  assert.ok(request);
  const answer = { task: 'T1', request_id: request.requestId, option: 'MySQL' };
  const save = t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  await call('answer_agent', answer, /Disk full/);
  assert.deepEqual(service.leadRecord(id).tasks[0].workers[0].pendingQuestion, request);
  assert.deepEqual(messages, ['From the lead:\n\nMySQL']);
  save.mock.restore();
  await call('answer_agent', answer);
  assert.deepEqual(messages, ['From the lead:\n\nMySQL']);
  assert.equal((await open()).leadRecord(id).tasks[0].workers[0].pendingQuestion, undefined);
});

test('answering through list_agents removes only the matching unclaimed wake', async (t) => {
  const { first, second, call, service, id } = await workers(t);
  await first('ask', ask);
  await second('ask', ask);
  const [early, claimed] = service
    .leadRecord(id)
    .tasks.map((task) => task.workers[0].pendingQuestion);
  assert.ok(early && claimed);
  assert.match(await call('list_agents', {}), new RegExp(early.requestId));
  await call('answer_agent', { task: 'T1', request_id: early.requestId, option: 'MySQL' });
  const wakes = await service.claimLeadWake(id);
  assert.deepEqual(
    wakes.map((wake) => wake.id),
    [claimed.requestId],
  );
  await call('answer_agent', { task: 'T2', request_id: claimed.requestId, option: 'MySQL' });
  assert.deepEqual(service.leadRecord(id).inbox, wakes);
  await service.settleLeadWake(id, [claimed.requestId]);
  assert.deepEqual(service.leadRecord(id).inbox, []);
});

test('a worker question survives restart, stays off the user strip and takes one answer as a lead message', async (t) => {
  const { id, first, bind, port, open, pullRequests, messages } = await workers(t);
  const result = await first('ask', ask);
  const service = await open();
  const { inbox, waiting, tasks } = service.leadRecord(id);
  const request = tasks[0].workers[0].pendingQuestion;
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
  assert.equal((await open()).leadRecord(id).tasks[0].workers[0].pendingQuestion, undefined);
  await resumed('ask', { ...ask, kind: 'blocker', options: [] });
});

test('read_handoff reports newer commits and dirty work, clips content, and treats missing as stale', async (t) => {
  const { first, call, workers: active, service, id, read } = await workers(t);
  const worker = active.get('W1');
  assert.ok(worker);
  assert.match(await call('list_agents', {}), /"handoff_stale":true/);
  await first('report', { status: 'working', summary: 'Current' });
  const file = await read(handoff);
  const inspect = () => call('read_handoff', { task: 'T1' });
  const current = await inspect();
  assert.match(current, /"stale":false,"stale_reason":null/);
  const updated = await service.handoffTime(id, 'T1', 'W1');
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
  active.delete('W1');
  const unchecked: { stale: boolean; stale_reason: string } = JSON.parse(await inspect());
  assert.equal(unchecked.stale, true);
  assert.equal(unchecked.stale_reason, 'Worktree could not be checked against HANDOFF.md.');
  const agents = await call('list_agents', {});
  const list: { tasks: { workers: { handoff_stale: boolean }[] }[] } = JSON.parse(agents);
  assert.equal(list.tasks[0].workers[0].handoff_stale, true);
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
