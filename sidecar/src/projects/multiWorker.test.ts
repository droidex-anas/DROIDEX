import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';

import { git } from '../gitWorktrees.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { end, plan, project, start, tasks, toolCaller } from '../testing/leadToolFixture.js';
import {
  initWorktreeRepo,
  mockWorkerChats,
  projectRuntime,
} from '../testing/projectRuntimeFixture.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { PortRanges } from './portRanges.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { ProjectStore } from './projectStore.js';
import { readPullRequest } from './pullRequests.js';

const reviewer = {
  ...start,
  role: 'reviewer',
  harness: 'claude',
  review_of: 'W1',
  task_text: 'Review the diff',
};
const resolve = { task: 'T1', summary: 'Verified the tests and reviewed the diff.' };

async function lead(t: TestContext) {
  const p = await project(t);
  await p.call('update_plan', { ...plan, tasks: [tasks[0], { ...tasks[1], order: 2 }] });
  const record = () => p.service.leadRecord(p.id);
  const worker = (index: number) => {
    const { id: workerId, appSessionId, assignmentId, harness } = record().tasks[0].workers[index];
    assert.ok(appSessionId && assignmentId);
    return toolCaller(
      createProjectMcpServer(
        { role: 'worker', projectId: p.id, taskId: 'T1', workerId },
        p.service,
        {
          currentAttempt: () => ({ appSessionId, assignmentId, harness }),
        },
      ),
    );
  };
  return { ...p, record, worker };
}

test('a refused new checkout survives failed rollback and is removed after committed withdrawal', async (t) => {
  const { h, runtime, projects, id } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  await projects.bindLead(id, 'lead', projects.leadRecord(id).lead);
  const served = await runtime.serve({ id: 'lead', isCurrent: () => true });
  assert.ok(served);
  const call = toolCaller(served.server);
  await call('update_plan', {
    ...plan,
    tasks: plan.tasks.map((task) => ({ ...task, harness: 'droid' })),
  });
  t.mock.method(h.manager.chatLaunches, 'catalog', async () => [
    { provider: 'droid', readiness: 'ready', defaultModelId: 'test', models: [] },
  ]);
  t.mock.method(PortRanges.prototype, 'allocate', async () => ({ start: 4100, end: 4109 }));
  let restoreStorage = () => {};
  const chats = h.manager.chatLaunches;
  t.mock.method(chats, 'open', async (...[, bind]: Parameters<typeof chats.open>) => {
    await bind(sessionSummary({ appSessionId: 'refused' }));
    const storage = t.mock.method(ProjectStore.prototype, 'save', async () => {
      throw new Error('Disk full');
    });
    restoreStorage = () => storage.mock.restore();
    return null;
  });
  try {
    await call('start_agent', start, /could not be withdrawn.*Disk full/);
    const worker = projects.leadRecord(id).tasks[0].workers[0];
    assert.ok(worker?.worktree && worker.pendingStart);
    const checkout = worker.worktree;
    assert.ok((await stat(checkout)).isDirectory());
    restoreStorage();
    await projects.retryWorkerStartSettlement(id, 'T1', worker.id, () => {});
    assert.deepEqual(projects.read(id).tasks[0].workers, []);
    await assert.rejects(stat(checkout), { code: 'ENOENT' });
  } finally {
    restoreStorage();
  }
});

test('review_of starts a read-only review in a fresh worktree at the builder branch head', async (t) => {
  const { h, runtime, projects, id, served, historyLoaded } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  historyLoaded.resolve();
  await runtime.start();
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls));
  await runtime.deliver(id, 'Ship it', () => true);
  const server = served.get('lead')?.server;
  assert.ok(server);
  const call = toolCaller(server);
  const chats = h.manager.chatLaunches;
  mockWorkerChats(t, chats);
  t.mock.method(chats, 'catalog', async () =>
    ['codex', 'claude'].map((provider) => ({
      provider,
      readiness: 'ready',
      defaultModelId: 'test',
      models: [],
    })),
  );
  t.mock.method(PortRanges.prototype, 'allocate', async () => ({ start: 4100, end: 4109 }));
  await call('update_plan', plan);
  await call('start_agent', start);
  const [builder] = projects.leadRecord(id).tasks[0].workers;
  assert.ok(builder.worktree && builder.appSessionId);
  const tree = await git(builder.worktree, ['rev-parse', 'HEAD^{tree}']);
  const head = await git(builder.worktree, [
    '-c',
    'user.name=Project Fixture',
    '-c',
    'user.email=test@example.invalid',
    'commit-tree',
    tree,
    '-p',
    'HEAD',
    '-m',
    'Builder changes',
  ]);
  await git(builder.worktree, ['update-ref', 'HEAD', head]);
  const worker = await runtime.serve({ id: builder.appSessionId, isCurrent: () => true });
  assert.ok(worker);
  await toolCaller(worker.server)('report', { status: 'done' });

  await call('start_agent', reviewer);
  const review = projects.leadRecord(id).tasks[0].workers[1];
  assert.ok(review.worktree && review.branch);
  assert.notEqual(review.worktree, builder.worktree);
  assert.notEqual(review.branch, builder.branch);
  assert.equal(await git(review.worktree, ['branch', '--show-current']), review.branch);
  assert.equal(await git(review.worktree, ['rev-parse', 'HEAD']), head);
  assert.equal(review.baseCommit, head);
  const brief = await projects.readBrief(id, 'T1', review.id);
  assert.match(
    brief?.content ?? '',
    /Review W1's committed changes read-only; git diff [0-9a-f]+ shows them\. Report your findings\. Do not commit or push\./,
  );
});

test('a done builder restarts in its own worktree and survives a refused restart', async (t) => {
  const { call, worker, record, port, read } = await lead(t);
  await call('start_agent', start);
  await worker(0)('report', { status: 'done', summary: 'Implemented the change' });
  const [builder] = record().tasks[0].workers;
  const brief = await read('tasks/T1/workers/W1/BRIEF.md');
  const launch = port.startWorker;
  const refused = t.mock.method(port, 'startWorker', async (...args: Parameters<typeof launch>) => {
    await launch(...args);
    return null;
  });
  const restart = { ...start, worker: 'W1', task_text: 'Fix the review findings' };
  await call('start_agent', restart, /was not admitted/);
  const [kept] = record().tasks[0].workers;
  assert.equal(kept.state, 'done');
  assert.equal(kept.assignmentId, builder.assignmentId);
  assert.deepEqual(await read('tasks/T1/workers/W1/BRIEF.md'), brief);
  refused.mock.restore();

  await call('start_agent', restart);
  const [restarted] = record().tasks[0].workers;
  assert.equal(record().tasks[0].workers.length, 1);
  assert.equal(restarted.id, builder.id);
  assert.equal(restarted.worktree, builder.worktree);
  assert.equal(restarted.branch, builder.branch);
  assert.notEqual(restarted.assignmentId, builder.assignmentId);
  assert.equal(restarted.state, 'working');
  assert.match(await worker(0)('read_team', { file: 'handoff' }), /Implemented the change/);
});

test('only lead verification resolves the task, unblocks later orders and persists without a wake', async (t) => {
  const { call, worker, record, service, id, open, read } = await lead(t);
  await call('resolve_task', { ...resolve, task: 'T9' }, /not in PLAN/);
  await call('resolve_task', resolve, /No worker has worked on T1/);
  for (const summary of ['', 'no\nnewlines', 'x'.repeat(401)])
    await call('resolve_task', { ...resolve, summary }, /^summary:/);
  await call('start_agent', start);
  await call('resolve_task', resolve, /active worker W1 \(working\)/);
  await worker(0)('report', { status: 'done', message: 'T1 done\nTests passed.' });
  const task = record().tasks[0];
  assert.equal(task.state, 'working');
  assert.equal(task.workers[0].state, 'done');
  assert.equal(task.workers[0].ports, undefined);
  assert.match(record().inbox[0].text, /^T1 \(W1, builder, Codex\) reported done: T1 done/);
  const later = { ...start, task: 'T2' };
  await call('start_agent', later, /T1 .*not done yet/);
  await call('ask_user', { task: 'T1', question: 'Proceed?', options: ['Yes', 'No'] });
  await call('resolve_task', resolve, /waiting on you/);
  await service.answer(id, record().waiting[0].id, 'Yes');
  const inbox = record().inbox;
  await call('resolve_task', resolve);
  assert.deepEqual(record().inbox, inbox);
  await call('resolve_task', resolve, /already done/);
  await call('start_agent', start, /is done/);
  const resolved = (await open()).leadRecord(id).tasks[0];
  assert.equal(resolved.state, 'done');
  assert.equal(resolved.resolvedSummary, resolve.summary);
  assert.ok(resolved.resolvedAt);
  assert.ok((await read('LEAD.md')).content.includes(resolve.summary));
  assert.match(await call('start_agent', later), /"worker":"W2"/);
});

test('a long PLAN.md owner produces a bounded Unicode label that reloads', async (t) => {
  const { call, read, service, id, open } = await lead(t);
  const planFile = await read('PLAN.md');
  const label = '🔧'.repeat(40);
  await service.writeFile(
    id,
    'PLAN.md',
    planFile.content.replace('owner: builder', `owner: ${label} tools`),
    planFile.version,
  );
  await call('start_agent', start);
  assert.equal((await open()).leadRecord(id).tasks[0].workers[0].label, label);
});

test('a task order change gates a first worker and allows more workers on a task already started', async (t) => {
  const { call, read } = await lead(t);
  await call('start_agent', start);
  await call('update_plan', {
    ...plan,
    base_version: (await read('PLAN.md')).version,
    tasks: [{ ...tasks[0], order: 2 }, tasks[1], { ...tasks[2], order: 2 }],
  });
  await call('start_agent', { ...start, task: 'T3' }, /T2 .*not done yet/);
  await call('start_agent', start);
  await call('start_agent', start);
  assert.match(await call('start_agent', start), /"state":"queued"/);
});

test('ending an explicitly selected queued worker unblocks task resolution', async (t) => {
  const { call, record } = await lead(t);
  for (let i = 0; i < 4; i++) await call('start_agent', start);
  for (const worker of ['W1', 'W2', 'W3']) await call('interrupt_agent', { ...end, worker });
  await call('resolve_task', resolve, /active worker W4 \(queued\)/);
  await call('interrupt_agent', { ...end, worker: 'W4' });
  assert.equal(record().tasks[0].workers[3].state, 'stopped');
  await call('resolve_task', resolve);
});

test('review separation follows actual workers in both directions, with strict ids and same-task review targets', async (t) => {
  const { call, record } = await lead(t);
  await call('start_agent', { ...start, role: 'x'.repeat(41) }, /^role:/);
  for (const title of [
    'Build',
    'Run all the parser tests',
    'Test\nparser',
    `Test ${'x'.repeat(76)}`,
  ])
    await call('start_agent', { ...start, title }, /^title:/);
  await call('start_agent', { ...start, worker: 'W0' }, /^worker:/);
  await call('start_agent', { ...start, review_of: 'T1' }, /^review_of:/);
  await call('start_agent', start);
  await call('start_agent', { ...start, role: 'tester', harness: 'claude' });
  await call('start_agent', { ...reviewer, harness: 'codex' }, /different harnesses/);
  await call('start_agent', { ...reviewer, role: undefined });
  await call('start_agent', { ...reviewer, review_of: 'W9' }, /no available branch/);
  await call('start_agent', { ...start, harness: 'claude' }, /different harnesses/);
  assert.equal(record().tasks[0].workers.length, 3);
  const p = await project(t);
  await p.call('update_plan', {
    ...plan,
    tasks: [tasks[0], { ...tasks[1], reviews: 'T1', harness: 'claude' }],
  });
  await p.call('start_agent', { ...start, harness: 'droid' });
  await p.call('start_agent', { ...start, task: 'T2', harness: 'droid' }, /different harnesses/);
  await p.call('start_agent', { ...reviewer, task: 'T2' }, /no available branch/);
  await p.call('start_agent', { ...start, task: 'T2', harness: 'devin' });
  await p.call('start_agent', { ...start, harness: 'devin' }, /different harnesses/);
});

test('lead tools choose only matching workers and name every ambiguous target', async (t) => {
  const { call, worker, workers, record, port, pullRequests, service, id, open } = await lead(t);
  const message = { task: 'T1', sender: 'lead', text: 'Check tests' };
  const answer = { task: 'T1', request_id: 'same', text: 'Go' };
  const target = { task: 'T1' };
  const sent = t.mock.method(port, 'messageWorker');
  const answered = t.mock.method(port, 'answerWorker');
  pullRequests.view = async (branch) =>
    readPullRequest(
      JSON.stringify({
        number: 42,
        url: `https://example.org/${branch}/pull/42`,
        state: 'OPEN',
        isDraft: false,
        mergeable: 'MERGEABLE',
        reviewDecision: '',
        statusCheckRollup: [],
      }),
    );
  await call('start_agent', start);
  await worker(0)('report', { status: 'working', summary: 'Builder' });
  await call('message_agent', message);
  assert.match(await call('read_handoff', target), /summary: Builder/);
  await call('pr_status', target);
  await call('start_agent', {
    ...start,
    harness: 'claude',
    role: 'reviewer',
    title: 'Review the diff',
  });
  assert.match(await call('read_handoff', target), /summary: Builder/);
  await worker(1)('report', { status: 'working', summary: 'Reviewed' });
  const pending = [
    { kind: 'question' as const, requestId: 'same', summary: 'Which?', options: [] },
  ];
  const first = workers.get('W1');
  const second = workers.get('W2');
  assert.ok(first && second);
  first.pending = pending;
  await call('answer_agent', answer);
  second.pending = pending;
  for (const [name, input] of [
    ['answer_agent', answer],
    ['message_agent', message],
    ['interrupt_agent', end],
    ['read_handoff', target],
    ['pr_status', target],
  ] as const) {
    await call(name, input, /W1 \(Codex\), W2 \(Claude Code\)/);
    await call(name, { ...input, worker: 'W9' }, /not on T1/);
  }
  await call('answer_agent', { ...answer, worker: 'W2' });
  await call('message_agent', { ...message, worker: 'W2' });
  assert.deepEqual(
    sent.mock.calls.map((c) => c.arguments[0]),
    ['worker-W1', 'worker-W2'],
  );
  assert.deepEqual(
    answered.mock.calls.map((c) => c.arguments[0]),
    ['worker-W1', 'worker-W2'],
  );
  assert.match(await call('read_handoff', { ...target, worker: 'W2' }), /summary: Reviewed/);
  await call('pr_status', { ...target, worker: 'W2' });
  const list = JSON.parse(await call('list_agents', {}));
  assert.equal(list.running, 2);
  assert.match(list.tasks[0].workers[0].pull_request, /W1\/pull/);
  assert.match(list.tasks[0].workers[1].pull_request, /W2\/pull/);
  await call('interrupt_agent', { ...end, worker: 'W2' });
  assert.deepEqual(
    record().tasks[0].workers.map((w) => w.state),
    ['working', 'paused'],
  );
  await call('interrupt_agent', end);
  assert.equal(record().tasks[0].state, 'paused');
  const launch = port.startWorker;
  let restartPrompt: string | undefined;
  port.startWorker = (input, bind) =>
    launch(input, async (assignment) => {
      restartPrompt = await bind(assignment);
      return restartPrompt;
    });
  const restart = JSON.parse(await call('start_agent', { ...start, worker: 'W2' }));
  assert.equal(restart.harness, 'claude');
  assert.equal(restart.worktree, second.worktree);
  assert.equal(record().tasks[0].workers.length, 2);
  assert.match(restartPrompt ?? '', /continuing T1\/W2.*read_team with file "handoff"/);
  assert.match(await worker(1)('read_team', { file: 'handoff' }), /summary: Reviewed/);
  assert.equal(service.read(id).tasks[0].workers[1].title, 'Review the diff');
  await call('interrupt_agent', { ...end, worker: 'W2' });
  await call('start_agent', { ...start, worker: 'W2', title: 'Check the fixes' });
  assert.equal((await open()).read(id).tasks[0].workers[1].title, 'Check the fixes');
});

test('PR wakes use the named worker when a task has distinct branches', async (t) => {
  const { call, pullRequests } = await lead(t);
  await call('start_agent', start);
  await call('start_agent', reviewer);
  const lookup = t.mock.method(pullRequests, 'view', async (branch: string) =>
    readPullRequest(
      JSON.stringify({
        number: 42,
        url: `https://example.org/${branch}/pull/42`,
        state: 'OPEN',
        isDraft: false,
        mergeable: 'MERGEABLE',
        reviewDecision: '',
        statusCheckRollup: [],
      }),
    ),
  );
  const wake = { kind: 'pull-request', task: 'T1', note: 'Watch CI' };
  await call('set_wake', { ...wake, worker: 'W0' }, /^worker:/);
  await call('set_wake', wake, /W1 \(Codex\), W2 \(Claude Code\)/);
  assert.match(await call('set_wake', { ...wake, worker: 'W2' }), /W2\/pull/);
  assert.equal(lookup.mock.callCount(), 1);
});

test('direct brief and handoff edits sync only the matching task and worker files', async (t) => {
  const { call, worker, read, service, id } = await lead(t);
  await call('start_agent', start);
  const edit = async (path: string, before: string, after: string) => {
    const file = await read(path);
    assert.ok(file.content.includes(before));
    await service.writeFile(id, path, file.content.replace(before, after), file.version);
  };
  const brief = 'tasks/T1/BRIEF.md';
  const firstBrief = 'tasks/T1/workers/W1/BRIEF.md';
  const secondBrief = 'tasks/T1/workers/W2/BRIEF.md';
  const handoff = 'tasks/T1/HANDOFF.md';
  const firstHandoff = 'tasks/T1/workers/W1/HANDOFF.md';
  const secondHandoff = 'tasks/T1/workers/W2/HANDOFF.md';
  await edit(brief, 'Implement the change', 'Build it');
  assert.deepEqual(await read(firstBrief), await read(brief));
  await call('start_agent', reviewer);
  await edit(secondBrief, 'Review the diff', 'Review the tests');
  assert.deepEqual(await read(secondBrief), await read(brief));
  assert.match((await read(firstBrief)).content, /Build it/);

  // The same words from both workers: the task's copy still follows the last to report.
  const summary = 'Tests are current';
  await worker(1)('report', { status: 'working', summary });
  await worker(0)('report', { status: 'working', summary });
  await edit(handoff, summary, 'Tests pass');
  assert.deepEqual(await read(firstHandoff), await read(handoff));
  await edit(secondHandoff, summary, 'Reviewed');
  assert.match((await read(handoff)).content, /Tests pass/);
  assert.match((await read(secondHandoff)).content, /Reviewed/);
});

test('a quiet handoff update keeps the time the worker last reported', async (t) => {
  const { call, worker, record, service, id } = await lead(t);
  await call('start_agent', start);
  await worker(0)('report', { status: 'blocked', message: 'T1 blocked' });
  const sentAt = service.read(id).tasks[0].workers[0].reportedAt;
  assert.ok(sentAt);
  const handoffAt = record().tasks[0].workers[0].handoffUpdatedAt ?? 0;
  await worker(0)('report', { status: 'working', summary: 'Still going' });
  assert.ok((record().tasks[0].workers[0].handoffUpdatedAt ?? 0) > handoffAt);
  assert.equal(service.read(id).tasks[0].workers[0].reportedAt, sentAt);
});

test('concurrent workers keep questions, gates and grants isolated across reload', async (t) => {
  const { call, record, worker, id, service, open } = await lead(t);
  const gate = { kind: 'deploy', what: 'Release', command: 'vercel --prod', why: 'Ready' };
  const ask = { kind: 'choice', question: 'Proceed?', options: [] };
  await call('start_agent', start);
  await call('start_agent', {
    ...start,
    role: 'reviewer',
    harness: 'claude',
    task_text: 'Review the diff',
  });
  const [builderStart, reviewerStart] = record().tasks[0].workers;
  assert.deepEqual([builderStart.state, reviewerStart.state], ['working', 'working']);
  assert.ok(builderStart.worktree && reviewerStart.worktree);
  assert.notEqual(builderStart.worktree, reviewerStart.worktree);

  const builderCall = worker(0);
  const reviewerCall = worker(1);
  await builderCall('ask', ask);
  await reviewerCall('ask', ask);
  const [builder, review] = record().tasks[0].workers;
  assert.ok(builder.pendingQuestion && review.pendingQuestion);
  await call('answer_agent', {
    task: 'T1',
    request_id: builder.pendingQuestion.requestId,
    text: 'Yes',
  });
  const [answered, stillWaiting] = record().tasks[0].workers;
  assert.equal(answered.pendingQuestion, undefined);
  assert.deepEqual(stillWaiting.pendingQuestion, review.pendingQuestion);
  await builderCall('request_gate', gate);
  await reviewerCall('request_gate', gate);
  const waiting = record().waiting;
  assert.deepEqual(
    waiting.map((g) => g.workerId),
    ['W1', 'W2'],
  );
  const inbox = (await service.readFile(id, 'LEAD.md')).content;
  assert.match(inbox, /- Build T1 \(T1\/W1\) wants to deploy/);
  assert.match(inbox, /- Build T1 \(T1\/W2\) wants to deploy/);
  await service.answerGate(
    id,
    waiting[0].id,
    'Approve',
    async () => true,
    () => builder.worktree,
  );

  const afterApproval = await open();
  const reloaded = afterApproval.leadRecord(id);
  assert.equal(reloaded.tasks[0].workers[0].pendingQuestion, undefined);
  assert.deepEqual(reloaded.tasks[0].workers[1].pendingQuestion, review.pendingQuestion);
  assert.equal(reloaded.tasks[0].state, 'waiting on you');
  assert.deepEqual(reloaded.waiting, [waiting[1]]);
  await afterApproval.answerGate(
    id,
    waiting[1].id,
    'Approve',
    async () => true,
    () => review.worktree,
  );
  const restored = await open();
  const [builderWithGrant, reviewerWithGrant] = restored.leadRecord(id).tasks[0].workers;
  assert.equal(builderWithGrant.commandGrants?.length, 1);
  assert.equal(reviewerWithGrant.commandGrants?.length, 1);
  const [builderGrant] = builderWithGrant.commandGrants;
  const [reviewerGrant] = reviewerWithGrant.commandGrants;
  assert.equal(await restored.consumeCommandGrant(id, 'W1', reviewerGrant), false);
  assert.equal(await restored.consumeCommandGrant(id, 'W1', builderGrant), true);
  assert.equal(await restored.consumeCommandGrant(id, 'W1', builderGrant), false);
  assert.equal(await restored.consumeCommandGrant(id, 'W2', reviewerGrant), true);
  await restored.openPromptGate(id, 'T1', review, 'native', 'unreadable', 'Unrecognized action');
  assert.match(
    restored.leadRecord(id).waiting[0]?.text ?? '',
    /^Build T1 \(T1\/W2\) needs your approval/,
  );
  assert.match(
    (await restored.readFile(id, 'LEAD.md')).content,
    /- Build T1 \(T1\/W2\) needs your approval/,
  );
});

test('ending a worker removes only its pending question from the lead inbox', async (t) => {
  const { call, record, worker } = await lead(t);
  await call('start_agent', start);
  await call('start_agent', start);
  await worker(0)('ask', { kind: 'choice', question: 'Continue building?', options: [] });
  await worker(1)('ask', { kind: 'choice', question: 'Continue testing?', options: [] });
  const [first, second] = record().tasks[0].workers;
  assert.ok(first.pendingQuestion && second.pendingQuestion);
  await call('interrupt_agent', { ...end, worker: 'W1' });
  assert.equal(record().tasks[0].workers[0].pendingQuestion, undefined);
  assert.deepEqual(record().tasks[0].workers[1].pendingQuestion, second.pendingQuestion);
  assert.deepEqual(
    record().inbox.map((wake) => wake.id),
    [second.pendingQuestion.requestId],
  );
});

test(
  'three running workers on one task promote the oldest waiting worker across tasks on each done',
  { timeout: 20000 },
  async (t) => {
    const { h, runtime, projects, id, served, historyLoaded } = await projectRuntime();
    t.after(async () => {
      runtime.close();
      await h.dispose();
    });
    await initWorktreeRepo(h.home);
    historyLoaded.resolve();
    await runtime.start();
    const sessions = ['lead', 'one', 'two', 'three', 'four', 'five'].map(
      (name) => new FakeFactorySession(name, {}, h.calls),
    );
    h.runtime.createQueue.push(...sessions);
    await runtime.deliver(id, 'Ship it', () => true);
    const server = served.get('lead')?.server;
    assert.ok(server);
    const call = toolCaller(server);
    await call('update_plan', {
      ...plan,
      tasks: tasks.slice(0, 2).map((task) => ({ ...task, harness: 'droid' })),
    });
    const active = [];
    for (let i = 0; i < 3; i++) {
      await call('start_agent', start);
      const worker = served.get('worker')?.server;
      assert.ok(worker);
      active.push(toolCaller(worker));
    }
    assert.match(await call('start_agent', { ...start, task: 'T2' }), /"queue_position":1/);
    assert.match(await call('start_agent', start), /"queue_position":2/);
    await call('resolve_task', { ...resolve, task: 'T2' }, /W4 \(queued\)/);
    const snapshot = () => projects.leadRecord(id).tasks;
    assert.deepEqual(
      snapshot()[0].workers.map((w) => w.state),
      ['working', 'working', 'working', 'queued'],
    );
    await active[0]('report', { status: 'done' });
    await sessions[4].waitForPrompts(1);
    await t.waitFor(() => assert.equal(snapshot()[1].workers[0].pendingStart, undefined));
    assert.equal(snapshot()[1].workers[0].appSessionId, 'four');
    assert.equal(snapshot()[0].workers[3].state, 'queued');
    await active[1]('report', { status: 'done', message: 'T1 done' });
    await sessions[5].waitForPrompts(1);
    await t.waitFor(() => assert.equal(snapshot()[0].workers[3].pendingStart, undefined));
    assert.equal(snapshot()[0].workers[3].appSessionId, 'five');
    assert.equal(
      snapshot()
        .flatMap((task) => task.workers)
        .filter((w) => w.state === 'working').length,
      3,
    );
  },
);
