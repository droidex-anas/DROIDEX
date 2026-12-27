import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { ReasoningEffort } from '@droidex/protocol';

import {
  enableAlt,
  end,
  goal,
  plan,
  project,
  projectLibrary,
  start,
  tasks,
  testLimits,
  user,
} from '../testing/leadToolFixture.js';
import { parseBrief, parseTeam } from './formats.js';
import type { LeadToolPort } from './leadTools.js';
import { ProjectFolder } from './projectFolder.js';
import { ProjectStore } from './projectStore.js';
import type { routeTask } from './routing.js';

test('library_search returns only active Project artifacts and applicable non-personal memory without counting reads', async (t) => {
  const { call, id, root, port } = await project(t);
  const library = projectLibrary(t, root, port);
  const doc = { title: 'Launch', projectId: id, content: 'x'.repeat(350), kind: 'doc' } as const;
  const saved = library.saveArtifact({ ...doc, provider: 'codex', threadTitle: 'T1: Draft' });
  library.saveArtifact({ ...doc, projectId: 'another' });
  library.updateArtifact({ id: library.saveArtifact(doc).id, archived: true });
  const fact = {
    scope: 'team',
    projectId: id,
    text: 'Launch on Friday',
    kind: 'fact',
    sourceKind: 'agent',
  } as const;
  const { entry } = library.memory.remember(fact);
  library.memory.remember({ ...fact, projectId: 'another' });
  library.memory.remember({ ...fact, text: 'Private launch', personal: true });
  library.memory.remember({
    ...fact,
    scope: 'workspace',
    workspaceKey: join(root, 'elsewhere'),
    text: 'Other launch',
  });
  const artifacts = [
    {
      id: saved.id,
      title: doc.title,
      kind: doc.kind,
      created_at: saved.createdAt,
      source: 'Codex · T1: Draft',
      snippet: 'x'.repeat(300),
    },
  ];
  const memory = [{ id: entry.id, scope: fact.scope, kind: fact.kind, text: fact.text }];
  const search = async (args = {}) =>
    JSON.parse(await call('library_search', { query: ' Launch ', ...args }));
  assert.deepEqual(await search(), { artifacts, memory });
  assert.deepEqual(await search({ scope: 'memory' }), { artifacts: [], memory });
  assert.deepEqual(await search({ scope: 'artifacts' }), { artifacts, memory: [] });
  assert.deepEqual(await search({ kind: 'image' }), { artifacts: [], memory });
  assert.equal(library.memory.find(entry.id)?.readCount, 0);
});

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
      [4, 'copilot', null],
      [5, 'grok', null],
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

test('check_limits preserves all usage fields and filters by harness, not Droid login', async (t) => {
  const { call, root, port } = await project(t);
  await enableAlt(t, root);
  const all = await port.limits();
  assert.equal(await call('check_limits', {}), JSON.stringify(all));
  assert.deepEqual(
    all.harnesses.map(({ harness }) => harness),
    ['droid', 'droid', 'claude', 'codex', 'devin', 'opencode', 'copilot', 'grok', 'antigravity'],
  );
  const filtered: typeof all = JSON.parse(await call('check_limits', { harness: 'droid' }));
  assert.deepEqual(
    filtered.harnesses.map(({ profile, signed_in }) => [profile, signed_in]),
    [
      ['main', true],
      ['alt', false],
    ],
  );
  const [codex] = (await port.limits('codex')).harnesses;
  assert.equal(
    await call('check_limits', { harness: 'codex' }),
    JSON.stringify({ harnesses: [{ ...codex, models: [{ id: 'test' }] }] }),
  );
  await call('check_limits', { harness: 'other' }, /^harness:/);
});

test('a stale replacement returns the user edit and its version, without losing runtime state', async (t) => {
  const { service, id, read, call } = await project(t);
  await call('start_agent', start, /There is no PLAN.md yet/);
  await call('update_plan', { ...plan, goal: 'changed' }, /^goal:/);
  await call('update_plan', { ...plan, tasks: [] }, /^tasks:/);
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
  const rerouted = { ...tasks[0], harness: 'claude' };
  await call('update_plan', { ...update, tasks: [rerouted, tasks[1]] }, /T1 has run on Codex/);
  await call('update_plan', { ...update, tasks: tasks.slice(0, 2) });
  assert.deepEqual(service.read(id).tasks, [
    {
      id: 'T1',
      title: 'Build T1',
      state: 'working',
      workers: [
        {
          id: 'W1',
          title: 'Draft notes',
          label: 'builder',
          harness: 'codex',
          state: 'working',
          modelId: 'test',
          appSessionId: 'worker-W1',
        },
      ],
    },
    { id: 'T2', title: 'Build T2', state: 'planned', workers: [] },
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
      // A family name from before exact versions still starts, as its exact version.
      call('start_agent', {
        ...start,
        task: id,
        model: 'family',
        your_words: 'Keep the examples.',
      }),
    ),
  );
  assert.equal(service.read(id).tasks[0].workers[0].modelId, 'test');
  assert.match(results[3], /"state":"queued"/);
  assert.equal(
    service
      .read(id)
      .tasks.flatMap((t) => t.workers)
      .filter((w) => w.appSessionId).length,
    3,
  );
  assert.match(await call('list_agents', {}), /"running":3,"limit":3/);
  const brief = parseBrief((await read('tasks/T1/BRIEF.md')).content, 'T1');
  assert.ok(brief.ok);
  assert.equal(brief.value.fields.goal, goal);
  assert.equal(brief.value.fields['your words'], 'Keep the examples.');
  assert.equal(brief.value.fields['done when'], 'Tests pass');
  assert.match(await call('start_agent', start), /"queue_position":2/);
  await call('message_agent', { task: 'T4', sender: 'lead', text: 'Hi' }, /queued behind 3/);
});

test('a worker runs at the level it was asked for, and only at one its model lists', async (t) => {
  const { call, open, port, id } = await project(t);
  const info = await port.harness('codex');
  assert.ok(info.available);
  const supportedReasoningEfforts: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];
  const models = [{ ...info.models[0], supportedReasoningEfforts }];
  port.harness = () => Promise.resolve({ ...info, models });
  await call('update_plan', plan);
  await call(
    'start_agent',
    { ...start, effort: 'max' },
    /^test has no reasoning level max\. Its levels: low, medium, high, xhigh\. If the user asked for max, /,
  );
  assert.match(await call('start_agent', start), /"effort":"high"/);
  for (const task of ['T2', 'T3']) await call('start_agent', { ...start, task });
  const queued = await call('start_agent', { ...start, task: 'T4', effort: 'xhigh' });
  assert.match(queued, /"state":"queued".*"effort":"xhigh"/);
  const [worker] = (await open()).leadRecord(id).tasks[3].workers;
  assert.equal(worker.queuedLaunch?.effort, 'xhigh');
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
  await call('start_agent', { ...start, worker: 'W1', harness: 'claude' }, /Restart W1.*Codex/);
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
  assert.deepEqual(service.readyQueuedWorkers(id), ['W4']);
});

test('ask_user refuses to ask the user for a secret', async (t) => {
  const { call } = await project(t);
  const input = { question: 'What is your API key?', options: ['Yes', 'No'] };
  await call('ask_user', input, /secret/);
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

test('the file editor cannot remove a waiting task', async (t) => {
  const { service, id, call, read } = await project(t);
  await call('update_plan', plan);
  await call('ask_user', question);
  const file = await read('PLAN.md');
  const edit = file.content.replace(/## T1:[\s\S]*?(?=## T2:)/, '');
  await assert.rejects(service.writeFile(id, 'PLAN.md', edit, file.version), /T1/);
  assert.deepEqual(await read('PLAN.md'), file);
  assert.equal(service.read(id).tasks[0].id, 'T1');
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
  port.limit = async (_, profile) => ({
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

test('rescue and move_task refuse until the task is paused and its handoff fits the step', async (t) => {
  const { call, port, root, id, service } = await project(t);
  const [t1, t2] = plan.tasks;
  await call('update_plan', { ...plan, tasks: [t1, { ...t2, reviews: 'T1', harness: 'claude' }] });
  await call('start_agent', start);
  // T2's reviewer runs on Droid, though PLAN.md names Claude.
  await call('start_agent', { ...start, task: 'T2', harness: 'droid' });
  await call(
    'rescue',
    { task: 'T1' },
    /^T1's worker is still running\. End it with interrupt_agent mode "end" first\.$/,
  );
  const move = { task: 'T1', note: 'Codex is out until Friday.' };
  await call(
    'move_task',
    move,
    /^T1 is still working on Codex\. A move needs it paused: interrupt_agent with mode "end" first\.$/,
  );
  await call('interrupt_agent', end);
  const stale = /^T1's HANDOFF\.md is stale\. Run rescue first; offer the move once it is fresh\.$/;
  await call('move_task', move, stale);
  await call('rescue', { task: 'T1' }, /^T1 has no transcript, so there is nothing to rescue\.$/);
  t.mock.method(port, 'hasTranscript', () => Promise.resolve(true));
  const started = { harness: 'droid' as const, model: 'test', appSessionId: 'rescue-T1' };
  const rescue = t.mock.method(port, 'rescue', () => Promise.resolve(started));
  assert.deepEqual(JSON.parse(await call('rescue', { task: 'T1' })), {
    task: 'T1',
    harness: 'droid',
    model: 'test',
    app_session_id: 'rescue-T1',
  });
  assert.deepEqual(
    rescue.mock.calls.map(({ arguments: [task, worker] }) => [task, worker?.id]),
    [['T1', 'W1']],
  );
  await service.beginRescue(id, 'T1', {
    appSessionId: 'rescue-T1',
    workerId: 'W1',
    workerAppSessionId: 'worker-W1',
  });
  await call('rescue', { task: 'T1' }, /^A rescue for T1 is already running\.$/);
  await call('move_task', move, stale);
  await service.endRescue(id, 'T1', 'rescue-T1');
  await new ProjectFolder(root).restore(id, 'tasks/T1/workers/W1/HANDOFF.md', 'Fresh');
  await call(
    'rescue',
    { task: 'T1' },
    /^T1's HANDOFF\.md is current \(updated .+, after the last commit\)\. Read it with read_handoff\.$/,
  );
  const offered = JSON.parse(await call('move_task', move));
  assert.equal(offered.options.at(-1), 'Keep it paused');
  assert.ok(offered.options.length > 1);
  // Not its own harness, nor one its reviewer is planned or running on.
  assert.ok(
    !offered.options.some((option: string) => /^(Codex|Claude|Droid)/.test(option)),
    offered.options,
  );
  const [item] = service.leadRecord(id).waiting;
  assert.equal(offered.waiting_id, item.id);
  assert.ok(item.kind === 'failure');
  assert.equal(item.text, 'Build T1 (T1): Codex is out until Friday.');
  assert.deepEqual(item.choices?.at(-1), { kind: 'keep-paused' });
  assert.ok(item.choices?.slice(0, -1).every((choice) => choice.kind === 'move'));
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
