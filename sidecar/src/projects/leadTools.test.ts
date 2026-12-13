import assert from 'node:assert/strict';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { deferred } from '../testing/deferred.js';
import {
  enableAlt,
  end,
  goal,
  plan,
  project,
  start,
  tasks,
  testLimits,
  user,
} from '../testing/leadToolFixture.js';
import { parseBrief, parseTeam } from './formats.js';
import type { LeadToolPort } from './leadTools.js';
import { readPullRequest } from './pullRequests.js';
import { WAKE_CAP, WAKE_CAP_ITEM_ID } from './ProjectService.js';
import { ProjectFolder } from './projectFolder.js';
import { ProjectStore } from './projectStore.js';
import type { routeTask } from './routing.js';

const pr = 'https://example.org/repo/pull/42';
const pull = {
  number: 42,
  url: pr,
  state: 'OPEN',
  isDraft: false,
  mergeable: 'MERGEABLE',
  reviewDecision: '',
  statusCheckRollup: [],
};

test('route ranks a planned task without starting a worker or editing the Project', async (t) => {
  const { call, id, service, port, workers } = await project(t);
  await call('route', { task: 'T1' }, /There is no PLAN.md yet. Write it with update_plan first/);
  await call('update_plan', {
    ...plan,
    tasks: [tasks[0], { ...tasks[1], owner: 'reviewer', harness: 'claude', reviews: 'T1' }],
  });
  await call('route', { task: 'T7' }, /T7 is not in PLAN.md. Add it with update_plan first/);
  await call('remember', { section: 'routing', text: 'reviewer: droid, opencode' });
  const limits = testLimits((provider) => ({
    meters: [{ id: 'five', window: 'five_hour', usedPercent: provider === 'droid' ? 92 : 30 }],
  }));
  port.limits = (provider) => limits.read(provider);
  const files = await service.files(id);
  const record = service.leadRecord(id);
  const result: ReturnType<typeof routeTask> = JSON.parse(await call('route', { task: 'T2' }));
  assert.equal(result.task, 'T2');
  assert.equal(result.kind, 'reviewer');
  assert.deepEqual(
    result.options.map(({ rank, harness, left_pct }) => [rank, harness, left_pct]),
    [
      [1, 'opencode', null],
      [2, 'claude', 70],
      [3, 'devin', null],
    ],
  );
  assert.match(result.options[0].reason, /TEAM.md/);
  assert.deepEqual(result.skipped, [
    { harness: 'droid', reason: 'Droid (92% used)' },
    { harness: 'codex', reason: 'Codex (builds T1, which this reviews)' },
  ]);
  assert.equal(workers.size, 0);
  assert.equal(service.leadRecord(id), record);
  assert.deepEqual(await service.files(id), files);
});

test('route treats missing or blank TEAM.md as no preferences', async (t) => {
  const { call, root, id } = await project(t);
  await call('update_plan', plan);
  const expected = await call('route', { task: 'T1' });
  const path = join(root, id, 'TEAM.md');
  await writeFile(path, ' \n');
  assert.equal(await call('route', { task: 'T1' }), expected);
  await unlink(path);
  assert.equal(await call('route', { task: 'T1' }), expected);
});

test('route uses valid preferences alongside draft rules and malformed routing lines', async (t) => {
  const { call, root, id } = await project(t);
  await call('update_plan', plan);
  const draft = `# TEAM
## Rules
Still drafting this rule
## Decisions
- builder: claude
## Routing
- builder: codex, unknown
- builder: opencode, devin
`;
  assert.equal(parseTeam(draft).ok, false);
  await writeFile(join(root, id, 'TEAM.md'), draft);
  const result: ReturnType<typeof routeTask> = JSON.parse(await call('route', { task: 'T1' }));
  assert.deepEqual(
    result.options.slice(0, 2).map(({ harness }) => harness),
    ['opencode', 'devin'],
  );
});

test('check_limits preserves all usage fields and filters by harness, not Droid login', async (t) => {
  const { call, root, port } = await project(t);
  await enableAlt(t, root);
  const all = await port.limits();
  assert.equal(await call('check_limits', {}), JSON.stringify(all));
  assert.deepEqual(
    all.harnesses.map(({ harness }) => harness),
    ['droid', 'droid', 'claude', 'codex', 'devin', 'opencode'],
  );
  const filtered: typeof all = JSON.parse(await call('check_limits', { harness: 'droid' }));
  assert.deepEqual(
    filtered.harnesses.map(({ profile, signed_in }) => [profile, signed_in]),
    [
      ['main', true],
      ['alt', false],
    ],
  );
  assert.equal(
    await call('check_limits', { harness: 'codex' }),
    JSON.stringify(await port.limits('codex')),
  );
  await call('check_limits', { harness: 'other' }, /^harness:/);
});

for (const tool of ['route', 'check_limits']) {
  test(`${tool} refuses stale leads and archived Projects, including during usage reads`, async (t) => {
    const { call, port, service, id } = await project(t);
    await call('update_plan', plan);
    const input = tool === 'route' ? { task: 'T1' } : {};
    let active = true;
    port.isCurrent = () => active;
    port.limits = async () => {
      active = false;
      return { harnesses: [] };
    };
    await call(tool, input, /no longer active/);
    port.limits = async () => assert.fail('An inactive lead must not read limits');
    await call(tool, input, /no longer active/);
    active = true;
    await service.archive(id, true);
    await call(tool, input, /This Project was archived/);
  });
}

test('a stale replacement returns the user edit and its version, without losing runtime state', async (t) => {
  const { service, id, read, call } = await project(t);
  await call('start_agent', start, /There is no PLAN.md yet/);
  await call('update_plan', { ...plan, goal: 'changed' }, /^goal:/);
  await call('update_plan', { ...plan, tasks: tasks.slice(0, 1) }, /^tasks:/);
  await call(
    'update_plan',
    { ...plan, tasks: [tasks[0], { ...tasks[1], reviews: 'T1' }] },
    /a review runs on another harness/,
  );
  await call('update_plan', plan);
  const original = await read('PLAN.md');
  assert.match(original.content, /goal: Ship the release notes/);
  const edit = original.content.replace('Build T1', 'Draft notes');
  const version = await service.writeFile(id, 'PLAN.md', edit, original.version);
  const stale = await call(
    'update_plan',
    { ...plan, base_version: original.version },
    /changed since version/,
  );
  assert.ok(stale.includes(edit) && stale.includes(version));
  await call('update_plan', plan, /already exists/);
  assert.equal((await read('PLAN.md')).content, edit);
  await call('start_agent', start);
  const update = { ...plan, base_version: version };
  await call('update_plan', { ...update, tasks: tasks.slice(1) }, /T1 still has a worker/);
  await call(
    'update_plan',
    { ...update, tasks: [{ ...tasks[0], harness: 'claude' }, tasks[1]] },
    /T1 has run on Codex/,
  );
  await call('update_plan', { ...update, tasks: tasks.slice(0, 2) });
  assert.deepEqual(service.read(id).tasks, [
    { id: 'T1', state: 'working', workerAppSessionId: 'worker-T1' },
    { id: 'T2', state: 'planned' },
  ]);
});

test('TEAM edits are atomic, exact and idempotent, with grammar failures leaving the file alone', async (t) => {
  const { read, call } = await project(t);
  const line = { section: 'rules', text: 'No push' };
  await Promise.all([call('remember', line), call('remember', { ...line, text: 'Test first' })]);
  assert.match(await call('remember', line), /"changed":false/);
  const file = await read('TEAM.md');
  await call('remember', { ...line, text: 'two\nlines' }, /^Write one line/);
  await call('remember', { ...line, replaces: 'no push' }, /no Rules line "no push"/);
  await call('remember', { section: 'routing', text: 'review: cursor' }, /TEAM.md routing/);
  assert.deepEqual(await read('TEAM.md'), file);
  await call('remember', { ...line, text: 'Test twice', replaces: 'Test first' });
  const team = parseTeam((await read('TEAM.md')).content);
  assert.ok(team.ok);
  assert.deepEqual(team.value.rules, ['No push', 'Test twice']);
});

test('a start respects order, model, provenance and the three-worker limit even for concurrent calls', async (t) => {
  const { call, read, service, id } = await project(t);
  await call('update_plan', { ...plan, tasks: [...tasks, { ...tasks[0], id: 'T5', order: 2 }] });
  await call(
    'start_agent',
    { ...start, task: 'T5' },
    /T5 has order 2, and T1 \(order 1\) is not done yet/,
  );
  await call('start_agent', { ...start, model: 'other' }, /not a Codex model/);
  await call('start_agent', { ...start, your_words: 'invented' }, /user's own words/);
  await call('start_agent', { ...start, may_touch: Array(21).fill('*') }, /^may_touch:/);
  await call('start_agent', { ...start, may_touch: ['../file'] }, /^may_touch:/);
  const results = await Promise.all(
    tasks.map(({ id }) =>
      call('start_agent', { ...start, task: id, your_words: 'Keep the examples.' }),
    ),
  );
  assert.match(results[3], /"state":"queued"/);
  assert.equal(service.read(id).tasks.filter((task) => task.workerAppSessionId).length, 3);
  assert.match(await call('list_agents', {}), /"running":3,"limit":3/);
  const brief = parseBrief((await read('tasks/T1/BRIEF.md')).content, 'T1');
  assert.ok(brief.ok);
  assert.equal(brief.value.fields.goal, goal);
  assert.equal(brief.value.fields['your words'], 'Keep the examples.');
  assert.equal(brief.value.fields['done when'], 'Tests pass');
  await call('start_agent', start, /already has a worker/);
  await call('message_agent', { task: 'T4', sender: 'lead', text: 'Hi' }, /queued behind 3/);
});

test('only a whole original message is forwarded as the user; ending pauses without discarding the brief', async (t) => {
  const { call, messages, service, id, read, root } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const input = { task: 'T1', sender: 'user', text: user.trim() };
  await call('message_agent', { ...input, text: 'Do not push.' }, /copied whole/);
  await call(
    'message_agent',
    { ...input, sender: 'lead', text: ' Forwarded from project chat (user message m1):' },
    /Start with your own words/,
  );
  await call('message_agent', input);
  await call('message_agent', { ...input, sender: 'lead', text: 'Check CI' });
  assert.deepEqual(messages, [
    `Forwarded from project chat (user message m1):\n\n${user}`,
    'From the lead:\n\nCheck CI',
  ]);
  const stop = { task: 'T1', reason: 'Review' };
  await call('interrupt_agent', { ...stop, mode: 'turn' }, /idle/);
  await call('interrupt_agent', { ...stop, mode: 'end' });
  assert.equal(service.read(id).tasks[0].state, 'paused');
  await call('message_agent', input, /no running worker/);
  assert.match((await read('tasks/T1/BRIEF.md')).content, /Implement the change/);
  const file = await read('PLAN.md');
  const edit = file.content.replace('harness: codex', 'harness: claude');
  await assert.rejects(service.writeFile(id, 'PLAN.md', edit, file.version), /T1 has run on Codex/);
  await writeFile(join(root, id, 'PLAN.md'), edit);
  await call('start_agent', start, /last ran on Codex.*Claude Code/);
});

test('queued workers keep their order without live sessions and a stop frees only the oldest place', async (t) => {
  const { call, workers, service, id, open } = await project(t);
  await call('update_plan', { ...plan, tasks: [...tasks, { ...tasks[0], id: 'T5' }] });
  for (const task of ['T1', 'T2', 'T3']) await call('start_agent', { ...start, task });
  await call('ask_user', question);
  assert.match(await call('start_agent', { ...start, task: 'T5' }), /"queue_position":1/);
  assert.match(await call('start_agent', { ...start, task: 'T4' }), /"queue_position":2/);
  workers.delete('T4');
  workers.delete('T5');
  const saved = (await open()).read(id);
  assert.deepEqual(saved.tasks.slice(3), [
    { id: 'T4', state: 'queued' },
    { id: 'T5', state: 'queued' },
  ]);
  await call('start_agent', { ...start, task: 'T5' }, /already has a worker/);
  const list = await call('list_agents', {});
  assert.match(list, /"running":3/);
  assert.match(list, /"task":"T4"[^}]*"state":"queued"[^}]*"queue_position":2/);
  assert.match(list, /"task":"T5"[^}]*"state":"queued"[^}]*"queue_position":1/);
  await call('interrupt_agent', end);
  assert.match(await call('list_agents', {}), /"running":2/);
  assert.deepEqual(await service.admitWorker(id, 'T4'), { state: 'queued', position: 2 });
  assert.deepEqual(await service.admitWorker(id, 'T5'), { state: 'working' });
  assert.match(await call('list_agents', {}), /"task":"T4"[^}]*"queue_position":1/);
});

test('a queued reservation becomes launchable only when its bind settles', async (t) => {
  const { call, service, id, read, port } = await project(t);
  await call('update_plan', plan);
  for (const task of ['T1', 'T2', 'T3']) await call('start_agent', { ...start, task });
  const bound = deferred();
  const resume = deferred();
  const launch = port.startWorker;
  port.startWorker = (input, bind) =>
    launch(input, async (assignment) => {
      const brief = await bind(assignment);
      bound.resolve();
      await resume.promise;
      return brief;
    });
  const queued = call('start_agent', { ...start, task: 'T4' });
  await Promise.race([bound.promise, queued]);
  try {
    assert.deepEqual(await service.releaseWorker(id, 'T1', 'paused'), []);
    const file = await read('PLAN.md');
    const edit = file.content.replace(/(## T4:[\s\S]*?harness: )codex/, '$1claude');
    await assert.rejects(
      service.writeFile(id, 'PLAN.md', edit, file.version),
      /T4 has run on Codex/,
    );
    assert.deepEqual(await read('PLAN.md'), file);
    let ready: string[] | undefined;
    const unsubscribe = service.onChange(() => {
      ready = service.readyQueuedWorkers(id);
    });
    try {
      resume.resolve();
      assert.match(await queued, /"state":"queued"/);
      assert.deepEqual(ready, ['T4']);
    } finally {
      unsubscribe();
    }
    const expectedTask = service.leadRecord(id).tasks[3];
    const brief = await read('tasks/T4/BRIEF.md');
    const parsed = parseBrief(brief.content, 'T4');
    assert.ok(parsed.ok);
    const promote = () =>
      service.admitWorker(id, 'T4', {
        expectedTask,
        appSessionId: 'worker-T4',
        brief: parsed.value,
        baseVersion: brief.version,
        planVersion: file.version,
        checkCurrent: () => {},
      });
    const [first, second] = await Promise.allSettled([promote(), promote()]);
    assert.ok(first.status === 'fulfilled' && first.value.state === 'working');
    assert.ok('settle' in first.value);
    assert.ok(second.status === 'rejected' && /still starting/.test(String(second.reason)));
    await first.value.settle('accepted');
    assert.deepEqual(service.readyQueuedWorkers(id), []);
  } finally {
    resume.resolve();
    await queued;
  }
});

test('a refused promotion keeps its FIFO place ahead of a same-clock arrival', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 13, 10));
  const { call, service, id, read } = await project(t);
  await call('update_plan', { ...plan, tasks: [...tasks, { ...tasks[0], id: 'T5' }] });
  for (const task of ['T1', 'T2', 'T3']) await call('start_agent', { ...start, task });
  assert.match(await call('start_agent', { ...start, task: 'T5' }), /"queue_position":1/);
  await call('interrupt_agent', end);

  const expectedTask = service.leadRecord(id).tasks.find((task) => task.id === 'T5');
  assert.ok(expectedTask);
  const brief = await read('tasks/T5/BRIEF.md');
  const parsed = parseBrief(brief.content, 'T5');
  assert.ok(parsed.ok);
  const promoted = await service.admitWorker(id, 'T5', {
    expectedTask,
    appSessionId: 'worker-T5',
    brief: parsed.value,
    baseVersion: brief.version,
    planVersion: (await read('PLAN.md')).version,
    checkCurrent: () => {},
  });
  assert.ok(promoted.state === 'working' && 'settle' in promoted);
  assert.match(await call('start_agent', { ...start, task: 'T4' }), /"state":"queued"/);
  await promoted.settle('refused');

  assert.deepEqual(service.readyQueuedWorkers(id), ['T5']);
});

test('neither plan writer can put a queued worker behind unfinished work', async (t) => {
  const { call, service, id, read } = await project(t);
  await call('update_plan', plan);
  for (const task of ['T1', 'T2', 'T3']) await call('start_agent', { ...start, task });
  assert.match(await call('start_agent', { ...start, task: 'T4' }), /"state":"queued"/);
  const file = await read('PLAN.md');
  const blocked = /T4 has order 2, and T1 \(order 1\) is not done yet/;
  await call(
    'update_plan',
    {
      ...plan,
      base_version: file.version,
      tasks: tasks.map((task) => (task.id === 'T4' ? { ...task, order: 2 } : task)),
    },
    blocked,
  );
  await assert.rejects(
    service.writeFile(
      id,
      'PLAN.md',
      file.content.replace(/(## T4:[\s\S]*?)order: 1/, '$1order: 2'),
      file.version,
    ),
    blocked,
  );
  assert.deepEqual(await read('PLAN.md'), file);
  await call('interrupt_agent', end);
  assert.deepEqual(service.readyQueuedWorkers(id), ['T4']);
});

test('gated, unreadable and stale requests cannot be answered, and list_agents bounds pending detail', async (t) => {
  const { call, workers, port } = await project(t);
  const answers = t.mock.method(port, 'answerWorker');
  await call('update_plan', plan);
  await call('start_agent', start);
  const worker = workers.get('T1');
  assert.ok(worker);
  const permission = { kind: 'permission' as const, summary: 's'.repeat(201) };
  worker.pending = [
    { ...permission, requestId: 'gate', gate: { kind: 'deploy', detail: 'vercel --prod' } },
    { ...permission, requestId: 'unknown', gate: 'unreadable' },
    { ...permission, requestId: 'safe', gate: 'none' },
    { kind: 'question', requestId: 'db', summary: 'Database?', options: ['Postgres', 'MySQL'] },
    { ...permission, requestId: 'fifth', gate: 'none' },
    { ...permission, requestId: 'sixth', gate: 'none' },
  ];
  const list = await call('list_agents', {});
  assert.ok(
    list.includes('fifth') && !list.includes('sixth') && !list.includes(permission.summary),
  );
  const answer = { task: 'T1', decision: 'allow' };
  await call(
    'answer_agent',
    { ...answer, request_id: 'gate' },
    /gated step \(deploy: `vercel --prod`\)/,
  );
  await call('answer_agent', { ...answer, request_id: 'unknown' }, /can't read/);
  assert.equal(answers.mock.callCount(), 0);
  await call('answer_agent', { task: 'T1', request_id: 'safe' }, /give decision/);
  await call('answer_agent', { task: 'T1', request_id: 'db', option: 'SQLite' }, /Postgres, MySQL/);
  await call('answer_agent', { ...answer, request_id: 'missing' }, /has no request/);
  port.answeredRequest = () => ({ by: 'user', at: Date.now() - 120_000 });
  await call(
    'answer_agent',
    { ...answer, request_id: 'old' },
    /answered by the user 2 minutes ago/,
  );
  assert.match(
    await call('answer_agent', { ...answer, request_id: 'safe' }),
    /"answered_by":"lead"/,
  );
  assert.equal(answers.mock.callCount(), 1);
});

test('pr_status retains the URL across restart, counts all checks and names only ten failures', async (t) => {
  const { call, pullRequests, open, id, root } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  await call('pr_status', { task: 'T1' }, /branch projects\/T1 has no pull request yet/);
  pullRequests.view = async (target, cwd) => {
    assert.equal(target, 'projects/T1');
    assert.equal(cwd, root);
    return readPullRequest(
      JSON.stringify({
        ...pull,
        reviewDecision: 'CHANGES_REQUESTED',
        statusCheckRollup: [
          { context: 'external', state: 'SUCCESS' },
          { name: 'running', status: 'IN_PROGRESS', conclusion: null },
          ...Array.from({ length: 11 }, (_, i) => ({
            context: `job-${String(i)}`,
            state: 'FAILURE',
          })),
        ],
      }),
    );
  };
  const result = await call('pr_status', { task: 'T1' });
  assert.match(result, /"passed":1,"failed":11,"pending":1/);
  assert.ok(result.includes('job-9') && !result.includes('job-10'));
  assert.match(result, /"review":"changes requested","mergeable":"yes"/);
  const restarted = await open();
  assert.equal(restarted.leadRecord(id).tasks[0].pullRequestUrl, pr);
  assert.ok(!('pullRequestUrl' in restarted.read(id).tasks[0]));
  assert.ok((await call('list_agents', {})).includes(pr));
});

test('a PR wake can refresh at five; timed wakes enforce both bounds and reset offset', async (t) => {
  const { call, port, pullRequests, service, id } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  pullRequests.view = async () => readPullRequest(JSON.stringify(pull));
  const wake = { kind: 'time', note: 'check' };
  await call('set_wake', { ...wake, in_minutes: 4 }, /at least 5 minutes/);
  await call('set_wake', { ...wake, in_minutes: 1441 }, /at most 24 hours/);
  await call('set_wake', { ...wake, at: '2026-02-30 12:00' }, /^at:/);
  await call('set_wake', { ...wake, at: new Date().toISOString() }, /at least 5 minutes/);
  await call('set_wake', { ...wake, in_minutes: 5 });
  await call('set_wake', { ...wake, in_minutes: 1440 });
  const resetAt = Date.now() + 600_000;
  port.harness = async () => ({ available: false, overLimit: true, resetAt });
  await call('set_wake', { kind: 'limit-reset', harness: 'claude', note: 'check' });
  const reset = service.leadRecord(id).wakes.at(-1);
  assert.ok(reset?.kind === 'time');
  assert.equal(reset.at, resetAt + 60_000);
  assert.equal(reset.note, 'Claude Code limit reset: check');
  await call('set_wake', { ...wake, in_minutes: 15 });
  const watch = { kind: 'pull-request', task: 'T1', note: 'old' };
  const first = await call('set_wake', watch);
  await call('set_wake', { ...wake, in_minutes: 5 }, /already has 5 wakes/);
  assert.equal(await call('set_wake', { ...watch, note: 'new' }), first);
  assert.equal(service.leadRecord(id).wakes.length, 5);
  assert.equal(service.leadRecord(id).wakes.at(-1)?.note, 'new');
});

test('questions deduplicate at capacity, preserve a running worker, and do not spend the chat update allowance', async (t) => {
  const { service, id, call, read } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const input = { question: 'Proceed?', options: ['Yes', 'No'], task: 'T1' };
  await call('ask_user', { ...input, question: 'What is your API key?' }, /secret/);
  const first = await call('ask_user', input);
  const item = service.leadRecord(id).waiting[0];
  assert.equal(item.kind, 'question');
  assert.equal(service.read(id).tasks[0].state, 'waiting on you');
  assert.match((await read('LEAD.md')).content, /T1: Proceed/);
  assert.match(await call('list_agents', {}), /"running":1/);
  await call('start_agent', start, /waiting on your question/);
  await call('answer_agent', { task: 'T1', request_id: item.id, text: 'Yes' }, /has no request/);
  for (const task of tasks)
    await call('ask_user', { question: task.title, options: input.options });
  assert.equal(await call('ask_user', input), first);
  await call('ask_user', { ...input, question: 'More?' }, /5 questions/);
  const update = { kind: 'result', text: 'Done' };
  for (let i = 0; i < 3; i++) await call('notify_user', update);
  await call('notify_user', update, /posted 3 updates/);
  assert.equal(service.leadRecord(id).waiting.length, 5);
});

test('the cap and five lead questions coexist, even when the lead repeats the cap text', async (t) => {
  const { service, id, call, open } = await project(t);
  for (let i = 0; i < WAKE_CAP; i++) {
    await service.queueWake(id, { kind: 'report', text: 'Update' });
    const batch = await service.claimLeadWake(id);
    await service.settleLeadWake(
      id,
      batch.map((wake) => wake.id),
    );
  }
  await service.queueWake(id, { kind: 'report', text: 'Held' });
  const ask = (question: string) => call('ask_user', { question, options: ['Yes', 'No'] });
  await Promise.all([ask('Ship?'), service.claimLeadWake(id)]);
  const cap = service.leadRecord(id).waiting.find((item) => item.id === WAKE_CAP_ITEM_ID);
  assert.ok(cap);
  await ask(cap.text);
  for (const text of ['When?', 'Where?', 'Why?']) await ask(text);
  assert.equal(await service.answerQuestion(id, cap.id), undefined);
  const saved = (await open()).leadRecord(id).waiting;
  assert.equal(saved.length, 6);
  assert.equal(saved.filter((item) => item.text === cap.text).length, 2);
  await service.continueGoal(id);
  assert.deepEqual(
    (await open()).leadRecord(id).waiting,
    saved.filter((item) => item.id !== cap.id),
  );
});

function replaceLeadOnSave(t: test.TestContext, port: LeadToolPort) {
  const save = ProjectStore.prototype.save;
  t.mock.method(
    ProjectStore.prototype,
    'save',
    function (this: ProjectStore, ...args: Parameters<typeof save>) {
      port.isCurrent = () => false;
      return save.apply(this, args);
    },
  );
}

test('a wake set by a replaced lead never reaches the stored queue', async (t) => {
  const { id, call, port, open } = await project(t);
  replaceLeadOnSave(t, port);
  await call('set_wake', { kind: 'time', in_minutes: 5, note: 'Check' }, /no longer active/);
  assert.deepEqual((await open()).leadRecord(id).wakes, []);
});

test('ordinary wakes must still be future at commit, unlike an imminent reset', async (t) => {
  let now = Date.UTC(2026, 11, 13, 10);
  t.mock.method(Date, 'now', () => now);
  const { id, call, port, open } = await project(t);
  const save = ProjectStore.prototype.save;
  const advanceWhileStaging = (delay: number) =>
    t.mock.method(
      ProjectStore.prototype,
      'save',
      function (this: ProjectStore, ...args: Parameters<typeof save>) {
        now += delay;
        return save.apply(this, args);
      },
    );
  const ordinary = advanceWhileStaging(6 * 60_000);
  await call('set_wake', { kind: 'time', in_minutes: 5, note: 'CI' }, /future/);
  ordinary.mock.restore();
  assert.deepEqual((await open()).leadRecord(id).wakes, []);

  const at = now + 1;
  port.harness = async () => ({ available: false, overLimit: true, resetAt: at - 60_000 });
  advanceWhileStaging(2);
  await call('set_wake', { kind: 'limit-reset', harness: 'codex', note: 'CI' });
  const [wake] = (await open()).leadRecord(id).wakes;
  assert.ok(wake.kind === 'time');
  assert.equal(wake.at, at);
});

test('a finished task cannot restart or lose its completion check', async (t) => {
  const { id, service, read, call } = await project(t, [{ id: 'T1', state: 'done' }]);
  await call('update_plan', plan);
  await call('start_agent', start, /T1 is done/);
  const file = await read('PLAN.md');
  await call(
    'update_plan',
    {
      ...plan,
      base_version: file.version,
      tasks: [{ ...tasks[0], done_when: 'Not checked' }, tasks[1]],
    },
    /T1 is done; its done-when stays as it was/,
  );
  await assert.rejects(
    service.writeFile(
      id,
      'PLAN.md',
      file.content.replace('done when: Tests pass', 'done when: Not checked'),
      file.version,
    ),
    /T1 is done; its done-when stays as it was/,
  );
  assert.deepEqual(await read('PLAN.md'), file);
});

const question = { task: 'T1', question: 'First?', options: ['Yes', 'No'] };

test('a replacement lead invalidates a TEAM edit queued behind another write', async (t) => {
  const { service, id, read, port, call } = await project(t);
  const before = await read('TEAM.md');
  const write = ProjectFolder.prototype.write;
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.mock.method(
    ProjectFolder.prototype,
    'write',
    async function (this: ProjectFolder, ...args: Parameters<typeof write>) {
      if (args[1] === 'notes/first.md') await blocked;
      return write.apply(this, args);
    },
  );
  const first = service.writeFile(id, 'notes/first.md', 'A note');
  const edit = call('remember', { section: 'rules', text: 'Old lead' }, /no longer active/);
  await Promise.resolve();
  port.isCurrent = () => false;
  release();
  await Promise.all([first, edit]);
  assert.deepEqual(await read('TEAM.md'), before);
});

test('a lead replaced during record save cannot commit its question', async (t) => {
  const { service, port, id, call, open } = await project(t);
  await call('update_plan', plan);
  replaceLeadOnSave(t, port);
  await call('ask_user', question, /no longer active/);
  assert.deepEqual((await open()).leadRecord(id).waiting, []);
  assert.deepEqual(service.leadRecord(id).waiting, []);
});

test('lead replacement between the plan and record writes restores the old plan', async (t) => {
  const { port, call, read, open, id } = await project(t);
  await call('update_plan', plan);
  const previous = await read('PLAN.md');
  replaceLeadOnSave(t, port);
  await call(
    'update_plan',
    { ...plan, base_version: previous.version, tasks: tasks.slice(1) },
    /no longer active/,
  );
  assert.deepEqual(await read('PLAN.md'), previous);
  assert.equal((await open()).read(id).tasks.length, 4);
});

test('a question committed just before lead replacement is not displayed by the old lead', async (t) => {
  const { published, port, call, id, open } = await project(t);
  await call('update_plan', plan);
  const display = t.mock.method(port, 'showQuestion');
  published.mock.mockImplementation(() => {
    port.isCurrent = () => false;
  });
  await call('ask_user', question);
  assert.equal((await open()).leadRecord(id).waiting.length, 1);
  assert.equal(display.mock.callCount(), 0);
});

for (const state of ['working', 'waiting']) {
  test(`the file editor cannot remove a ${state} task`, async (t) => {
    const { service, id, call, read } = await project(t);
    await call('update_plan', plan);
    if (state === 'working') await call('start_agent', start);
    else await call('ask_user', question);
    const file = await read('PLAN.md');
    const edit = file.content.replace(/## T1:[\s\S]*?(?=## T2:)/, '');
    await assert.rejects(service.writeFile(id, 'PLAN.md', edit, file.version), /T1/);
    assert.deepEqual(await read('PLAN.md'), file);
    assert.equal(service.read(id).tasks[0].id, 'T1');
  });
}

test('overlapping questions restore the latest worker state only after the last answer', async (t) => {
  const { id, call, open } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  await call('ask_user', question);
  await call('ask_user', { ...question, question: 'Second?' });
  const saved = (await open()).leadRecord(id);
  await call('interrupt_agent', end);
  const restarted = await open();
  await restarted.answerQuestion(id, saved.waiting[1].id);
  assert.equal(restarted.read(id).tasks[0].state, 'waiting on you');
  await restarted.answerQuestion(id, saved.waiting[0].id);
  const final = (await open()).leadRecord(id);
  assert.equal(final.tasks[0].state, 'paused');
  assert.deepEqual(final.waiting, []);
});

test('a malformed plan can be listed, compared by raw version and repaired', async (t) => {
  const { root, id, read, call } = await project(t);
  await call('update_plan', plan);
  const original = await read('PLAN.md');
  await writeFile(join(root, id, 'PLAN.md'), 'unfinished edit');
  const { version } = await read('PLAN.md');
  assert.ok((await call('list_agents', {})).includes(version));
  await call('update_plan', { ...plan, base_version: original.version }, /unfinished edit/);
  await call('update_plan', { ...plan, base_version: version });
  assert.deepEqual(await read('PLAN.md'), original);
});

test('a hand-added task can label an update and start without resaving the plan', async (t) => {
  const { root, id, read, call, open } = await project(t);
  await call('update_plan', plan);
  const { content } = await read('PLAN.md');
  await writeFile(join(root, id, 'PLAN.md'), content.replaceAll('T1', 'T5'));
  await call('notify_user', { task: 'T5', kind: 'result', text: 'Ready' });
  await call('start_agent', { ...start, task: 'T5' });
  assert.deepEqual(
    (await open()).read(id).tasks.map(({ id, state }) => [id, state]),
    [
      ['T5', 'working'],
      ['T2', 'planned'],
      ['T3', 'planned'],
      ['T4', 'planned'],
    ],
  );
});

test('arming a PR wake resolves the current branch even after pr_status cached a URL', async (t) => {
  const { call, pullRequests, service, id } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  pullRequests.view = async () => readPullRequest(JSON.stringify(pull));
  await call('pr_status', { task: 'T1' });
  const url = pr.replace('42', '43');
  pullRequests.view = async () => readPullRequest(JSON.stringify({ ...pull, number: 43, url }));
  const input = { kind: 'pull-request', task: 'T1', note: 'CI' };
  const armed = await call('set_wake', input);
  assert.ok(armed.includes(url));
  assert.equal(await call('set_wake', input), armed);
  assert.equal(service.leadRecord(id).wakes.length, 1);
  pullRequests.view = async () => ({ status: 'no-pr' });
  await call('set_wake', input, /no pull request/);
});

test('limit-reset wakes use the selected Droid login and reject misplaced or disabled profiles', async (t) => {
  const { call, root, port, service, id } = await project(t);
  const input = { kind: 'limit-reset', harness: 'droid', profile: 'alt', note: 'Resume' };
  await call('set_wake', input, /enabled Droid profile/);
  await enableAlt(t, root);
  await call('set_wake', { ...input, harness: 'codex' }, /only Droid/);
  const timed = { kind: 'time', in_minutes: 10, profile: 'main', note: 'Resume' };
  const watch = { kind: 'pull-request', task: 'T1', profile: 'alt', note: 'Resume' };
  await call('set_wake', timed, /profile:/);
  await call('set_wake', watch, /profile:/);
  const main = Date.now() + 600_000;
  const alt = main + 600_000;
  port.harness = async (_, profile) => ({
    available: false,
    overLimit: true,
    resetAt: profile === 'alt' ? alt : main,
  });
  await call('set_wake', input);
  await call('set_wake', { ...input, profile: 'main' });
  assert.deepEqual(
    service.leadRecord(id).wakes.map((wake) => [wake.note, wake.kind === 'time' && wake.at]),
    [
      ['Droid Alt limit reset: Resume', alt + 60_000],
      ['Droid limit reset: Resume', main + 60_000],
    ],
  );
});

test('a reset wake can be imminent but not elapsed or beyond 24 hours', async (t) => {
  const { port, call, service, id } = await project(t);
  const input = { kind: 'limit-reset', harness: 'claude', note: 'CI' };
  let resetAt = Date.now() + 120_000;
  port.harness = async () => ({ available: false, overLimit: true, resetAt });
  await call('set_wake', input);
  const wake = service.leadRecord(id).wakes[0];
  assert.ok(wake.kind === 'time');
  assert.equal(wake.at, resetAt + 60_000);
  resetAt = Date.now() - 120_000;
  await call('set_wake', input, /future/);
  resetAt = Date.now() + 86_400_000;
  await call('set_wake', input, /at most 24 hours/);
});

test('string limits and refusals count Unicode code points', async (t) => {
  const { call } = await project(t);
  const text = '𠮷'.repeat(300);
  await call('remember', { section: 'rules', text });
  await call(
    'remember',
    { section: 'rules', text: `${text}a` },
    /301 characters; the limit is 300/,
  );
});

test('ordinary prose starting with Forwarded is not a forwarded caption', async (t) => {
  const { call, messages } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const text = 'Forwarded from project chat means the user wrote it.';
  await call('message_agent', { task: 'T1', sender: 'lead', text });
  assert.deepEqual(messages, [`From the lead:\n\n${text}`]);
});
