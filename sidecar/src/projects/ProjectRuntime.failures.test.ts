import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { ServerEvent } from '@droidex/protocol';
import { DroidErrorType } from '@factory/droid-sdk';

import { droidexUserDataDir } from '../droidexPaths.js';
import { git } from '../gitWorktrees.js';
import { LiveRuntimeJournal, liveRuntimeJournalPath } from '../liveRuntimeJournal.js';
import { deferred } from '../testing/deferred.js';
import {
  assistantTextDelta,
  FakeFactorySession,
  fakeProviderSession,
} from '../testing/fakeFactoryRuntime.js';
import { toolCaller } from '../testing/leadToolFixture.js';
import {
  initWorktreeRepo,
  projectRuntime,
  queuedWorker,
  runningWorker,
} from '../testing/projectRuntimeFixture.js';
import { chatCommand } from '../testing/sessionManagerTestContext.js';
import { createProjectCommandHandler } from './bridge.js';
import { parsePlan } from './formats.js';
import { createProjectMcpServer } from './projectMcpServer.js';

const execFileAsync = promisify(execFile);

const goal = 'Add a CHANGELOG entry and a test for it';
const task = {
  owner: 'builder',
  order: 1,
  assumptions: [],
};
const plan = {
  reason: 'The entry and its test touch different files.',
  tasks: [
    {
      ...task,
      id: 'T1',
      title: 'Add the CHANGELOG entry',
      harness: 'codex',
      done_when: 'CHANGELOG.md has the entry',
    },
    {
      ...task,
      id: 'T2',
      title: 'Add a test for the entry',
      harness: 'droid',
      done_when: 'npm test passes',
    },
  ],
};

/** A Project whose lead planned T1 on Codex and T2 on Droid, with both workers running. */
async function twoHarnessProject(t: TestContext) {
  const fixture = await projectRuntime();
  const { h, runtime, projects, id, historyLoaded, served } = fixture;
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  await git(h.home, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
  const codex: FakeFactorySession[] = [];
  t.mock.method(h.manager['providers'].codex, 'create', async () => {
    const next = codex.shift();
    assert.ok(next, 'No Codex session was queued.');
    return fakeProviderSession(next.sessionId, next);
  });
  t.mock.method(h.manager.chatLaunches, 'catalog', async () => [
    { provider: 'droid', readiness: 'ready', defaultModelId: 'model-default', models: [] },
    { provider: 'codex', readiness: 'ready', defaultModelId: 'test-model', models: [] },
  ]);
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, goal, () => true);
  const leadServer = served.get('lead')?.server;
  assert.ok(leadServer);
  const call = toolCaller(leadServer);
  await call('update_plan', plan);
  const first = new FakeFactorySession('worker-codex', {}, h.calls);
  const second = new FakeFactorySession('worker-droid', {}, h.calls);
  codex.push(first);
  h.runtime.createQueue.push(second);
  await call('start_agent', {
    task: 'T1',
    task_text: 'Add the entry under Unreleased.',
    may_touch: ['CHANGELOG.md'],
    effort: 'xhigh',
  });
  await projects.readFile(id, 'TEAM.md');
  await call('start_agent', {
    task: 'T2',
    task_text: 'Test that the entry is there.',
    may_touch: ['test/**'],
  });
  await first.waitForPrompts(1);
  await second.waitForPrompts(1);
  await h.waitForIdle();
  // The initial turns both end without reporting. Their wakes can coalesce.
  for (const identity of ['T1 (W1, builder, Codex)', 'T2 (W2, builder, Droid)']) {
    const notice = `${identity} ended its turn without calling report.`;
    while (!lead.prompts.some((prompt) => prompt.includes(notice)))
      await lead.waitForPrompts(lead.prompts.length + 1);
  }
  await h.waitForIdle();
  const record = () => projects.leadRecord(id);
  const worker = (taskId: string) => {
    const found = record()
      .tasks.find((t) => t.id === taskId)
      ?.workers.at(-1);
    assert.ok(found);
    return found;
  };
  const workerTools = async (appSessionId: string | undefined) => {
    assert.ok(appSessionId);
    const entry = await runtime.serve({ id: appSessionId, isCurrent: () => true });
    assert.ok(entry);
    return toolCaller(entry.server);
  };
  const events: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects, runtime }),
    (event) => events.push(event),
  );
  // Resolves once the runtime has written a failure item for the user to tap.
  const offered = deferred<string>();
  const offerFailure = projects.offerFailure.bind(projects);
  t.mock.method(
    projects,
    'offerFailure',
    async (...args: Parameters<typeof projects.offerFailure>) => {
      const waitingId = await offerFailure(...args);
      offered.resolve(waitingId);
      return waitingId;
    },
  );
  const tap = async (waitingId: string, answer: string) => {
    const requestId = `tap-${String(events.length)}`;
    await handle({ type: 'project.answer', requestId, projectId: id, waitingId, answer });
    const reply = events.at(-1);
    assert.ok(reply?.type === 'project.result' && reply.requestId === requestId);
    return reply.ok ? 'ok' : reply.error;
  };
  return {
    ...fixture,
    call,
    codex,
    lead,
    first,
    record,
    worker,
    workerTools,
    tap,
    failureItem: () => offered.promise,
  };
}

test('a capacity notification during a refused promotion is not lost', async (t) => {
  const { h, runtime, projects, id, task, worker } = await queuedWorker(t, false);
  const chats = h.manager.chatLaunches;
  const entered = deferred();
  const refusal = deferred<null>();
  let attempts = 0;
  const mock = t.mock.method(chats, 'open', () => {
    // First refuse without a notification; the Project still has a slot.
    if (++attempts === 1) return Promise.resolve(null);
    mock.mock.restore();
    entered.resolve();
    return refusal.promise;
  });
  await projects.releaseWorker(id, 'W1', 'done');
  await t.waitFor(() => assert.equal(attempts, 2), { timeout: 1500 });
  await entered.promise;
  runtime.capacityChanged();
  refusal.resolve(null);
  await t.waitFor(() => assert.equal(task('T5')?.state, 'working'), { timeout: 1500 });
  await worker.waitForPrompts(1);
});

test('a failing queued worker launch does not spin on its own capacity notification', async (t) => {
  const { h, runtime, projects, id, problems } = await queuedWorker(t, false);
  const chats = h.manager.chatLaunches;
  let attempts = 0;
  t.mock.method(chats, 'open', () => {
    attempts += 1;
    runtime.capacityChanged();
    return Promise.reject(new Error('Harness unavailable'));
  });
  await projects.releaseWorker(id, 'W1', 'done');
  await t.waitFor(() => assert.equal(problems.length, 1), { timeout: 1500 });
  await t.waitFor(() => assert.equal(runtime['promoting'].has(id), false), { timeout: 1500 });
  await projects.readFile(id, 'TEAM.md');
  assert.equal(attempts, 1);
  assert.match(problems[0] ?? '', /Harness unavailable/);
});

async function reportingWorker(t: TestContext) {
  const { h, runtime, projects, id, served, problems } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  const worker = new FakeFactorySession('worker', {}, h.calls);
  worker.queueStreamEvents([
    assistantTextDelta('Earlier message.', 'first'),
    assistantTextDelta('x'.repeat(400), 'last'),
    assistantTextDelta(' Tests\npassed.', 'last'),
  ]);
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls), worker);
  // Leave automatic delivery off so we can inspect wakes before coalescing.
  await runtime.deliver(id, goal, () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const callLead = toolCaller(lead);
  await callLead('update_plan', plan);
  const { app_session_id: appSessionId }: { app_session_id: string } = JSON.parse(
    await callLead('start_agent', {
      task: 'T2',
      task_text: 'Test the entry.',
      may_touch: ['test/**'],
    }),
  );
  await worker.waitForPrompts(1);
  await h.waitForIdle();
  const server = served.get('worker')?.server;
  const summary = h.manager.sessionSummary(appSessionId);
  assert.ok(server && summary);
  const call = toolCaller(server);
  const update = (streaming: boolean) =>
    runtime.observe({
      type: 'session.updated',
      session: { ...summary, phase: 'running', streaming },
    });
  const inbox = async () => {
    await projects.readFile(id, 'TEAM.md');
    assert.deepEqual(problems, []);
    return projects.leadRecord(id).inbox.map(({ text }) => text);
  };
  return { runtime, projects, h, callLead, call, worker, appSessionId, update, inbox };
}

test('late streaming updates during Stop cannot wake the lead again after a blocked report', async (t) => {
  const { h, callLead, call, appSessionId, update, inbox } = await reportingWorker(t);
  const chats = h.manager.chatLaunches;
  const get = chats.get.bind(chats);
  t.mock.method(chats, 'get', (id: string) => {
    const summary = get(id);
    return summary && id === appSessionId ? { ...summary, streaming: true } : summary;
  });
  update(true);
  await call('report', { status: 'blocked', message: 'Waiting for CI.' });
  const reported = await inbox();
  assert.match(reported.at(-1) ?? '', /reported blocked/);
  t.mock.method(h.manager, 'interruptProjectTurn', async () => {
    update(true);
    update(false);
    await inbox();
  });
  await callLead('interrupt_agent', { task: 'T2', mode: 'turn', reason: 'Wait' });
  assert.deepEqual(await inbox(), reported);
});

test('a silent wake cannot commit while provider close is pending', async (t) => {
  const { h, worker, appSessionId, update, inbox } = await reportingWorker(t);
  const initial = await inbox();
  const gate = worker.deferNextClose();
  update(true);
  update(false);
  const closing = h.handle({ type: 'session.close', appSessionId });
  try {
    await gate.entered;
    update(true);
    update(false);
    assert.deepEqual(await inbox(), initial);
  } finally {
    gate.resolve();
    await closing;
  }
  assert.deepEqual(await inbox(), initial);
});

test('silent turns wake once, while sent reports, questions and closed sessions do not', async (t) => {
  const { call, update, inbox, runtime, projects, appSessionId } = await reportingWorker(t);
  update(false);
  update(false);
  const initial = await inbox();
  assert.equal(initial.length, 1);
  assert.match(
    initial[0],
    /^T2 \(W1, builder, Droid\) ended its turn without calling report\. Its last message: …x{285} Tests passed\.\n/,
  );
  update(false);
  assert.deepEqual(await inbox(), initial);

  update(true);
  const report = projects.report.bind(projects);
  const race = t.mock.method(projects, 'report', (...args: Parameters<typeof report>) => {
    update(false);
    return report(...args);
  });
  await call('report', { status: 'blocked', message: 'Waiting for CI.' });
  race.mock.restore();
  const reported = await inbox();
  assert.deepEqual(reported, [
    ...initial,
    'T2 (W1, builder, Droid) reported blocked: T2 blocked\nWaiting for CI.',
  ]);

  update(true);
  await call('report', { status: 'working', summary: 'Started.' });
  update(false);
  const silent = await inbox();
  assert.equal(silent.length, 3);
  assert.match(silent[2], /without calling report/);
  assert.doesNotMatch(silent[2], /last message/);

  update(true);
  update(false);
  runtime.observe({ type: 'session.closed', appSessionId });
  assert.deepEqual(await inbox(), silent);

  update(true);
  await call('ask', { kind: 'choice', question: 'Which target?', options: ['A', 'B'] });
  update(false);
  const questions = await inbox();
  assert.equal(questions.length, 4);
  assert.match(questions[3], /Which target\?/);
  update(true);
  await call('report', { status: 'done' });
  update(false);
  assert.deepEqual(await inbox(), [...silent, 'T2 (W1, builder, Droid) reported done: T2 done']);
});

test('a worker that crashes twice is rescued, moved by one tap, and the Project still finishes', async (t) => {
  const p = await twoHarnessProject(t);
  const { h, call, lead, first, record, worker, workerTools, tap } = p;
  const beforeCrash = lead.prompts.length;
  const t1 = worker('T1');
  assert.ok(t1.worktree && t1.appSessionId);
  await (
    await workerTools(t1.appSessionId)
  )('report', {
    status: 'working',
    summary: 'Drafting the Unreleased entry.',
  });
  // The first crash restarts T1 once on Codex, in the same worktree.
  const retry = new FakeFactorySession('worker-retry', {}, h.calls);
  p.codex.push(retry);
  const retryTurn = retry.deferNextStream();
  // An error the harness retried past comes first; the crash, not it, decides what happens.
  first.queueStreamEvents([
    {
      type: 'error',
      message: '401 Unauthorized: refreshing the token and retrying',
      errorType: DroidErrorType.CONNECTION_ERROR,
      timestamp: new Date().toISOString(),
    },
  ]);
  first.nextStreamError = new Error('Codex exited with code 1');
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Mention the export button.' });
  await retry.waitForPrompts(1);
  const retried = worker('T1');
  assert.equal(retried.id, 'W1');
  assert.equal(retried.harness, 'codex');
  assert.equal(retried.worktree, t1.worktree);
  assert.ok(retried.appSessionId && retried.appSessionId !== t1.appSessionId);
  assert.equal(h.manager.isSessionLive(t1.appSessionId), false);
  assert.equal(h.manager.sessionSummary(retried.appSessionId)?.reasoningEffort, 'xhigh');
  // The restarted worker changes its worktree after the handoff, then crashes again.
  const changelog = join(t1.worktree, 'CHANGELOG.md');
  await writeFile(changelog, '## Unreleased\n\n- Added the export button.\n');
  const later = new Date(Date.now() + 60_000);
  await utimes(changelog, later, later);
  const rescuer = new FakeFactorySession('rescue', {}, h.calls);
  h.runtime.createQueue.push(rescuer);
  const rescueTurn = rescuer.deferNextStream();
  retry.queueStreamEvents([
    assistantTextDelta('Drafted the export button entry in CHANGELOG.md; committing it next.'),
  ]);
  retry.nextStreamError = new Error('Codex exited with code 1');
  retryTurn.resolve();
  await rescuer.waitForPrompts(1);
  const rescue = record().tasks[0].rescue;
  assert.ok(rescue);
  assert.equal(rescue.workerAppSessionId, retried.appSessionId);
  assert.equal(record().tasks[0].state, 'paused');
  assert.equal(worker('T1').state, 'paused');
  assert.equal(h.manager.isSessionLive(retried.appSessionId), false);
  const rescueSession = h.manager.sessionSummary(rescue.appSessionId);
  assert.equal(rescueSession?.cwd, t1.worktree);
  assert.equal(rescueSession?.autonomy, 'off');
  assert.equal(rescueSession?.projectTools, 'rescue-1');
  assert.match(rescuer.prompts[0], /^You are the rescue agent for T1\./);
  const rescueServer = p.served.get('rescue')?.server;
  assert.ok(rescueServer);
  const rescueTools = toolCaller(rescueServer);
  const page = JSON.parse(await rescueTools('read_transcript', { offset: 0 }));
  assert.match(page.entries_text, /You are continuing T1\/W1\./);
  assert.match(page.entries_text, /committing it next/);
  const reported = JSON.parse(
    await rescueTools('report', {
      status: 'stopped',
      changed: 'CHANGELOG.md has the export button entry, not yet committed.',
      left: 'Commit the entry.',
      message: 'T1 stopped\nCodex crashed twice. The entry is drafted, not committed.',
    }),
  );
  assert.equal(reported.rescued, true);
  rescueTurn.resolve();
  const offeredId = await p.failureItem();
  await h.waitForIdle();
  assert.equal(record().tasks[0].rescue, undefined);
  const handoff = await p.projects.readHandoff(p.id, 'T1', 'W1');
  assert.match(handoff?.content ?? '', /by the rescue agent \(Droid\), from the transcript/);
  const [item] = record().waiting;
  assert.ok(item.kind === 'failure');
  assert.equal(item.id, offeredId);
  assert.match(
    item.text,
    /^Add the CHANGELOG entry \(T1\) stopped on Codex: Codex crashed.* HANDOFF\.md is current\.$/,
  );
  assert.equal(item.options.at(-1), 'Keep it paused');
  assert.ok(!item.options.some((option) => /Codex/.test(option)), item.options.join(' | '));
  const moveTo = item.options.find((option) => /Droid/.test(option));
  assert.ok(moveTo, item.options.join(' | '));
  // The rescue's report reaches the lead; one tap then moves T1 without waking it again.
  await lead.waitForPrompts(beforeCrash + 1);
  assert.match(lead.prompts[beforeCrash], /the rescue agent \(Droid\) rewrote W1's HANDOFF\.md/);
  assert.doesNotMatch(lead.prompts[beforeCrash], /without calling report/);
  const leadPrompts = lead.prompts.length;
  const moved = new FakeFactorySession('worker-moved', {}, h.calls);
  h.runtime.createQueue.push(moved);
  assert.equal(await tap(item.id, moveTo), 'ok');
  await moved.waitForPrompts(1);
  // Only the moved worker's own turn, which ends without a report, may have woken it since.
  for (const prompt of lead.prompts.slice(leadPrompts))
    assert.match(prompt, /without calling report/);
  assert.ok(
    moved.prompts[0].startsWith(
      'You are continuing T1 from another agent. Read HANDOFF.md, then run git status and the done-when check before you change anything.',
    ),
  );
  assert.match(moved.prompts[0], /export button entry, not yet committed/);
  const resumed = worker('T1');
  assert.equal(resumed.id, 'W1');
  assert.equal(resumed.harness, 'droid');
  assert.equal(resumed.worktree, t1.worktree);
  assert.equal(resumed.state, 'working');
  assert.equal(h.manager.sessionSummary(resumed.appSessionId ?? '')?.cwd, t1.worktree);
  const written = parsePlan((await p.projects.readPlan(p.id))?.content ?? '');
  assert.ok(written.ok);
  assert.deepEqual(
    written.value.tasks.map(({ id, harness }) => [id, harness]),
    [
      ['T1', 'droid'],
      ['T2', 'droid'],
    ],
  );
  assert.deepEqual(record().waiting, []);
  // Both workers do the work in their worktrees, run their checks, and report the output.
  await git(t1.worktree, ['add', 'CHANGELOG.md']);
  const entry = await execFileAsync('git', ['grep', '--cached', '-n', 'export button'], {
    cwd: t1.worktree,
  });
  await (
    await workerTools(resumed.appSessionId)
  )('report', {
    status: 'done',
    message: `T1 done\n${entry.stdout.trim()}`,
  });
  // T2 takes T1's staged entry and tests the file itself.
  const t2 = worker('T2');
  assert.ok(t2.worktree);
  const staged = await execFileAsync('git', ['show', ':CHANGELOG.md'], { cwd: t1.worktree });
  await writeFile(join(t2.worktree, 'CHANGELOG.md'), staged.stdout);
  await mkdir(join(t2.worktree, 'test'), { recursive: true });
  await writeFile(
    join(t2.worktree, 'test', 'changelog.test.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import { readFileSync } from 'node:fs';",
      "import test from 'node:test';",
      "test('Unreleased has the export button entry', () => {",
      "  const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');",
      '  assert.match(changelog, /^## Unreleased\\n\\n- Added the export button\\.$/m);',
      '});',
      '',
    ].join('\n'),
  );
  const check = await execFileAsync(
    process.execPath,
    ['--test', '--test-reporter=tap', 'test/changelog.test.mjs'],
    { cwd: t2.worktree, env: { ...process.env, NODE_TEST_CONTEXT: undefined } },
  );
  const counts = check.stdout.match(/^# (?:pass|fail) \d+$/gm);
  assert.deepEqual(counts, ['# pass 1', '# fail 0']);
  await (
    await workerTools(t2.appSessionId)
  )('report', {
    status: 'done',
    message: `T2 done\nnode --test test/changelog.test.mjs: ${counts.join(', ')}`,
  });
  await h.waitForIdle();
  // The lead hears the reports, with the check's output, in its next turn.
  const checked = /node --test test\/changelog\.test\.mjs: # pass 1, # fail 0/;
  while (!lead.prompts.some((prompt) => checked.test(prompt)))
    await lead.waitForPrompts(lead.prompts.length + 1);
  await h.waitForIdle();
  await call('resolve_task', { task: 'T1', summary: 'The entry is in CHANGELOG.md.' });
  await call('resolve_task', { task: 'T2', summary: 'The test passes.' });
  const leadId = record().lead.appSessionId;
  assert.ok(leadId);
  const port = p.runtime['leadToolPort'](p.id, { id: leadId, isCurrent: () => true });
  const posted = t.mock.method(port, 'postUpdate');
  const notify = toolCaller(
    createProjectMcpServer(
      { projectId: p.id, role: 'lead' },
      p.projects,
      port,
      p.runtime['pullRequests'],
    ),
  );
  await notify('notify_user', {
    kind: 'summary',
    text: 'Added the CHANGELOG entry.\nThe test for the entry passes.',
  });
  const [kind, summary] = posted.mock.calls[0].arguments;
  assert.equal(kind, 'summary');
  assert.equal(summary, 'Added the CHANGELOG entry.\nThe test for the entry passes.');
  assert.deepEqual(
    record().tasks.map(({ id, state }) => [id, state]),
    [
      ['T1', 'done'],
      ['T2', 'done'],
    ],
  );
});

test('a rescue that ends its turn without a report is closed, and a move that cannot start leaves PLAN.md as it was', async (t) => {
  const p = await twoHarnessProject(t);
  const { h, call, first, record, worker, workerTools } = p;
  const t1 = worker('T1');
  assert.ok(t1.worktree && t1.appSessionId);
  await (
    await workerTools(t1.appSessionId)
  )('report', {
    status: 'working',
    summary: 'Drafting the Unreleased entry.',
  });
  const changelog = join(t1.worktree, 'CHANGELOG.md');
  await writeFile(changelog, '## Unreleased\n');
  const later = new Date(Date.now() + 60_000);
  await utimes(changelog, later, later);
  const rescuer = new FakeFactorySession('rescue', {}, h.calls);
  h.runtime.createQueue.push(rescuer);
  first.nextStreamError = new Error('429 Too Many Requests: usage limit reached');
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Mention the export button.' });
  const offeredId = await p.failureItem();
  await h.waitForIdle();
  assert.equal(rescuer.prompts.length, 1);
  assert.equal(record().tasks[0].rescue, undefined);
  const [item] = record().waiting;
  assert.ok(item.kind === 'failure');
  assert.equal(item.id, offeredId);
  assert.match(
    item.text,
    /HANDOFF\.md may be behind its worktree, and no rescue could rewrite it\.$/,
  );
  // A move whose new chat cannot start leaves T1 paused on Codex in PLAN.md, still offered.
  const moveTo = item.options.find((option) => /Droid/.test(option));
  assert.ok(moveTo);
  h.runtime.createQueue.push(new Error('Droid could not start.'));
  assert.match(await p.tap(item.id, moveTo), /could not start/);
  assert.deepEqual(
    record().waiting.map(({ id }) => id),
    [item.id],
  );
  const written = parsePlan((await p.projects.readPlan(p.id))?.content ?? '');
  assert.ok(written.ok);
  assert.equal(written.value.tasks[0].harness, 'codex');
  assert.equal(worker('T1').state, 'paused');
  assert.equal(worker('T1').harness, 'codex');
});
test("the user's own words on a failed lead's item reach that lead in its chat", async (t) => {
  const { id, runtime, lead, record, tap, failureItem } = await twoHarnessProject(t);
  lead.nextStreamError = new Error('401 Unauthorized: sign in again');
  await runtime.deliver(id, 'How is it going?', () => true);
  const waitingId = await failureItem();
  const chat = record().lead.appSessionId;
  const prompts = lead.prompts.length;
  assert.equal(await tap(waitingId, 'Signed in again, carry on'), 'ok');
  await lead.waitForPrompts(prompts + 1);
  assert.match(lead.prompts.at(-1) ?? '', /The user said: Signed in again, carry on/);
  assert.equal(record().lead.appSessionId, chat);
  assert.equal(record().heldLead, undefined);
  assert.deepEqual(record().waiting, []);
});

test('a failed lead leaves its workers running, queues their reports, and one tap restarts it from the files', async (t) => {
  const { h, id, projects, runtime, lead, record, worker, workerTools, tap, failureItem } =
    await twoHarnessProject(t);
  lead.nextStreamError = new Error('401 Unauthorized: sign in again');
  await runtime.deliver(id, 'How is it going?', () => true);
  const offeredId = await failureItem();
  const [item] = record().waiting;
  assert.equal(item.id, offeredId);
  assert.ok(item.kind === 'failure' && item.taskId === undefined);
  assert.match(
    item.text,
    /^The lead stopped on Droid: .* Workers keep running and their reports wait\./,
  );
  assert.equal(item.options.at(-1), 'Keep it paused');
  const restartOn = item.options.find((option) => /Droid/.test(option));
  assert.ok(restartOn, item.options.join(' | '));
  for (const taskId of ['T1', 'T2']) {
    const running = worker(taskId);
    assert.equal(running.state, 'working');
    assert.ok(running.appSessionId && h.manager.isSessionLive(running.appSessionId));
  }
  const leadPrompts = lead.prompts.length;
  await (
    await workerTools(worker('T2').appSessionId)
  )('report', {
    status: 'done',
    message: 'T2 done\nThe test for the entry passes.',
  });
  await h.waitForIdle();
  assert.equal(lead.prompts.length, leadPrompts);
  assert.equal(record().inbox.length, 1);
  const next = new FakeFactorySession('next-lead', {}, h.calls);
  h.runtime.createQueue.push(next);
  // Settlement rewrites LEAD.md after the new lead has received its snapshot.
  let restartFile: Promise<string> | undefined;
  const unsubscribe = projects.onChange(() => {
    if (!record().waiting.length)
      restartFile ??= projects.readFile(id, 'LEAD.md').then(({ content }) => content);
  });
  assert.equal(await tap(item.id, restartOn), 'ok');
  unsubscribe();
  await next.waitForPrompts(1);
  await h.waitForIdle();
  const [prompt] = next.prompts;
  assert.ok(restartFile && prompt.includes(await restartFile), 'LEAD.md');
  assert.ok(prompt.includes((await projects.readFile(id, 'TEAM.md')).content), 'TEAM.md');
  assert.ok(prompt.includes((await projects.readPlan(id))?.content ?? 'PLAN.md'), 'PLAN.md');
  assert.match(prompt, /You are the Project's lead now, in place of a lead that stopped\./);
  assert.match(prompt, /T2 done\nThe test for the entry passes\./);
  const restarted = record().lead.appSessionId;
  assert.ok(restarted && restarted !== 'lead');
  assert.equal(h.manager.sessionSummary(restarted)?.projectTools, 'lead-6');
  assert.deepEqual(record().waiting, []);
  assert.deepEqual(record().inbox, []);
  assert.equal(worker('T1').state, 'working');
});

test('a normal quit keeps a worker’s unfinished turn for the next run, and no ordinary chat’s', async (t) => {
  const { h, worker, appSessionId } = await runningWorker(t);
  const journal = new LiveRuntimeJournal(liveRuntimeJournalPath(droidexUserDataDir()));
  await h.create(chatCommand('ordinary', { cwd: h.home, goal: 'Say hello' }));
  await h.waitForIdle();
  const ordinary = h.manager.appSessionIds().find((id) => /provider/.test(id));
  assert.ok(ordinary);
  const ordinaryTurn = h.provider.deferNextStream(ordinary);
  const workerTurn = worker.deferNextStream();
  t.after(() => {
    ordinaryTurn.resolve();
    workerTurn.resolve();
  });
  for (const id of [appSessionId, ordinary])
    void h.handle({ type: 'session.send', appSessionId: id, text: 'Keep working' });
  await worker.waitForPrompts(2);
  await h.provider.waitForPrompts(ordinary, 2);
  await h.shutdown();
  assert.deepEqual(
    journal.read().sessions.map((session) => [session.appSessionId, session.streaming]),
    [[appSessionId, true]],
  );
});

test('after a restart the lead hears of a working worker with no turn, unless its limit reset continues it', async (t) => {
  const worker = (id: string, appSessionId: string) => ({
    id,
    label: 'builder',
    harness: 'droid' as const,
    state: 'working' as const,
    appSessionId,
  });
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime([
    { id: 'T1', title: 'Add the entry', state: 'working', workers: [worker('W1', 'cut-off')] },
    { id: 'T2', title: 'Test the entry', state: 'working', workers: [worker('W2', 'limited')] },
  ]);
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await projects.setWake(id, {
    kind: 'time',
    at: Date.now() + 3_600_000,
    note: 'The limit resets.',
    resumes: 'limited',
  });
  historyLoaded.resolve();
  await runtime.start();
  await runtime.reportStoppedWorkers();
  assert.deepEqual(
    projects.leadRecord(id).inbox.map(({ text }) => text.split('\n')[0]),
    ['T1 (W1, builder, Droid) has had no turn running since DROIDEX restarted.'],
  );
});
