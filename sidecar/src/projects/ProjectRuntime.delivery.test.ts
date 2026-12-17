import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDesignPrompt } from '../browser/designPromptPacks.js';
import { deferred } from '../testing/deferred.js';
import { OpenPrompts } from '../providers/codex/codexApprovals.js';
import { fakeClient } from '../providers/codex/codexTestSupport.js';
import { mcpElicitation } from '../providers/mcpElicitation.js';
import { PrAutoFixService } from '../pullRequests/PrAutoFixService.js';
import { PrAutoFixStore } from '../pullRequests/prAutoFixStore.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { writeProviderConversation } from '../testing/historyCharacterizationSupport.js';
import { end, plan, start, testLimits, toolCaller } from '../testing/leadToolFixture.js';
import { projectRuntime, runningWorker } from '../testing/projectRuntimeFixture.js';
import { errorEvents } from '../testing/sessionManagerTestContext.js';
import { sessionGuidance } from '../sessionGuidance.js';
import { classifyModelCost } from './routing.js';

test('worker instructions distinguish a silent commit handoff from a report to the lead', async (t) => {
  const { projects, id, server } = await runningWorker(t);
  const call = toolCaller(server);
  for (const guide of [
    sessionGuidance(undefined, undefined, 'worker'),
    (await projects.readFile(id, 'tasks/T1/BRIEF.md')).content,
  ]) {
    assert.match(guide ?? '', /each commit.*status: "working" without a message/);
    assert.match(guide ?? '', /"blocked", "needs input", or "done".*short plain-English message/);
  }
  const progress = await call('report', { status: 'working', summary: 'Committed the change' });
  assert.match(progress, /"sent":false/);
  assert.match(
    (await projects.readFile(id, 'tasks/T1/HANDOFF.md')).content,
    /Committed the change/,
  );
  const blocked = await call('report', { status: 'blocked', message: 'Waiting for review.' });
  assert.match(blocked, /"sent":true/);
});

test('a refused or failed Auto-fix leaves the slot and range available for retry', async (t) => {
  const { h, runtime, projects, id } = await projectRuntime([
    {
      id: 'T1',
      title: 'Build the release',
      state: 'working',
      workers: [
        { id: 'W1', state: 'done', harness: 'droid', label: 'builder', appSessionId: 'finished' },
      ],
    },
  ]);
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const wake = () => runtime.autoFix('finished', 'Fix CI', () => true);
  const deliver = t.mock.method(h.manager.chatLaunches, 'deliver', () =>
    Promise.resolve({ status: 'busy', retryOn: 'target' }),
  );
  assert.deepEqual(await wake(), { status: 'busy', retryOn: 'target' });
  deliver.mock.mockImplementation(() => Promise.reject(new Error('delivery failed')));
  await assert.rejects(wake(), /delivery failed/);
  assert.equal(projects.workerSlots(id, projects.leadRecord(id).tasks).running, 0);
  assert.deepEqual([...runtime['portRanges'].keys()], []);
});

test('done Auto-fix refuses an in-flight history resume and retries with ports', async (t) => {
  const { h, worker, runtime, server, appSessionId } = await runningWorker(t);
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  const closing = worker.deferNextClose();
  await toolCaller(server)('report', { status: 'done', message: 'Ready' });
  await closing.entered;
  closing.resolve();
  await h.manager['lifecycle'].waitForPendingClose(appSessionId);

  const history = new FakeFactorySession(worker.sessionId, {}, h.calls);
  const retry = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [history, retry]);
  const loading = h.runtime.deferNextLoad();
  const view = h.handle({ type: 'session.resume', appSessionId });
  await h.runtime.waitForLoad(worker.sessionId);
  assert.equal(h.runtime.loadCalls.at(-1)?.handlers.extraEnv?.DROIDEX_PORT_RANGE, undefined);
  const launches = h.manager.chatLaunches;
  const deliver = launches.deliver.bind(launches);
  t.mock.method(
    launches,
    'deliver',
    (...args: Parameters<typeof deliver>) => {
      const pending = deliver(...args);
      loading.resolve();
      return pending;
    },
    { times: 1 },
  );
  const wake = () => runtime.autoFix(appSessionId, 'Fix CI', () => true);
  assert.deepEqual(await wake(), { status: 'busy', retryOn: 'target' });
  await view;
  assert.deepEqual(history.prompts, []);
  assert.equal(h.manager.isSessionLive(appSessionId), false);
  const receipt = await wake();
  assert.equal(receipt.status, 'accepted');
  await receipt.settled;
  assert.ok(h.runtime.loadCalls.at(-1)?.handlers.extraEnv?.DROIDEX_PORT_RANGE);
  assert.equal(retry.prompts.length, 1);
  assert.equal(h.manager.isSessionLive(appSessionId), false);
});

test('done Auto-fix and start_agent share three slots and release ports to the queue', async (t) => {
  const { h, worker, runtime, server, call, appSessionId } = await runningWorker(t);
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  const closing = worker.deferNextClose();
  await toolCaller(server)('report', { status: 'done', message: 'Ready' });
  await closing.entered;
  closing.resolve();
  await h.manager['lifecycle'].waitForPendingClose(appSessionId);
  for (const name of ['second', 'third']) {
    const other = new FakeFactorySession(name, {}, h.calls);
    h.runtime.createQueue.push(other);
    await call('start_agent', start);
    await other.waitForPrompts(1);
  }
  const resumed = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [resumed]);
  const turn = resumed.deferNextStream();
  const wake = () => runtime.autoFix(appSessionId, 'Fix CI', () => true);
  const delivery = wake();
  await resumed.waitForPrompts(1);
  const next = new FakeFactorySession('next', {}, h.calls);
  const env = h.runtime.loadCalls.findLast((c) => c.sessionId === worker.sessionId)?.handlers
    .extraEnv;
  try {
    assert.ok(env);
    const first = Number(env.DROIDEX_PORT_START);
    const last = Number(env.DROIDEX_PORT_END);
    assert.equal(last - first, 9);
    assert.equal(env.DROIDEX_PORT_RANGE, [first, last].join('-'));
    for (const { extraEnv } of h.runtime.createCalls.slice(-2)) {
      assert.ok(
        extraEnv &&
          (Number(extraEnv.DROIDEX_PORT_END) < first || Number(extraEnv.DROIDEX_PORT_START) > last),
      );
    }
    const listing = await call('list_agents', {});
    assert.match(listing, /"running":3/);
    assert.ok(listing.includes(env.DROIDEX_PORT_RANGE));
    h.runtime.createQueue.push(next);
    assert.match(await call('start_agent', start), /"state":"queued"/);
  } finally {
    turn.resolve();
  }
  const receipt = await delivery;
  assert.equal(receipt.status, 'accepted');
  await receipt.settled;
  assert.equal(h.manager.isSessionLive(appSessionId), false);
  await next.waitForPrompts(1);
  assert.deepEqual(h.runtime.createCalls.at(-1)?.extraEnv, env);
  const loads = h.runtime.loadCalls.length;
  assert.deepEqual(await wake(), { status: 'busy', retryOn: 'capacity' });
  assert.equal(h.runtime.loadCalls.length, loads);
  assert.equal(resumed.prompts.length, 1);
});

test('archiving during the Droid Auto-fix permission write prevents dispatch and restores access', async (t) => {
  const { h, runtime, worker, projects, id, appSessionId } = await runningWorker(t);
  await h.handle({ type: 'session.updateSettings', appSessionId, autonomy: 'high' });
  const settings = worker.settings.length;
  const gate = worker.deferNextUpdateSettings();
  const wake = runtime.autoFix(appSessionId, 'Fix CI', () => true);
  try {
    await worker.waitForSettings(settings + 1);
    assert.deepEqual(worker.settings.at(-1), { autonomyLevel: 'off' });
    await projects.archive(id, true);
  } finally {
    gate.resolve();
  }
  const receipt = await wake;
  await h.waitForIdle();
  assert.equal(worker.prompts.length, 1);
  assert.notEqual(receipt.status, 'accepted');
  assert.deepEqual(worker.settings.at(-1), { autonomyLevel: 'high' });
});

test('archiving during scheduled preflight preserves the stopped worker without ending a turn', async (t) => {
  const { h, runtime, worker, projects, id, appSessionId } = await runningWorker(t);
  h.manager['registry'].updateSummary(appSessionId, {
    phase: 'paused',
    interruptReason: 'Stopped',
  });
  const ended = t.mock.fn();
  h.manager['lifecycle']['dependencies'].onTurnEnded = ended;
  const settings = worker.settings.length;
  const gate = worker.deferNextUpdateSettings();
  const wake = runtime.autoFix(appSessionId, formatDesignPrompt(h.home, 'Fix CI', []), () => true);
  try {
    await worker.waitForSettings(settings + 1);
    assert.deepEqual(worker.settings.at(-1), { disabledToolIds: ['TodoWrite'] });
    await projects.archive(id, true);
  } finally {
    gate.resolve();
  }
  assert.notEqual((await wake).status, 'accepted');
  await h.waitForIdle();
  assert.equal(worker.prompts.length, 1);
  const summary = h.manager.sessionSummary(appSessionId);
  assert.equal(summary?.streaming, false);
  assert.equal(summary?.phase, 'paused');
  assert.equal(summary?.interruptReason, 'Stopped');
  assert.equal(ended.mock.callCount(), 0);
});

test('archiving a Project during tool configuration prevents manual worker dispatch', async (t) => {
  const { h, worker, projects, id, appSessionId } = await runningWorker(t);
  h.manager['registry'].updateSummary(appSessionId, {
    phase: 'paused',
    interruptReason: 'Stopped',
  });
  const ended = t.mock.fn();
  h.manager['lifecycle']['dependencies'].onTurnEnded = ended;
  const settings = worker.settings.length;
  const gate = worker.deferNextUpdateSettings();
  const text = formatDesignPrompt(h.home, 'Too late', []);
  const send = h.handle({ type: 'session.send', appSessionId, text });
  try {
    await worker.waitForSettings(settings + 1);
    await projects.archive(id, true);
  } finally {
    gate.resolve();
  }
  await send;
  assert.equal(worker.prompts.length, 1);
  assert.match(errorEvents(h.events).at(-1)?.message ?? '', /Project worker is no longer active/);
  assert.equal(h.manager.sessionSummary(appSessionId)?.streaming, false);
  assert.equal(h.manager.sessionSummary(appSessionId)?.phase, 'paused');
  assert.equal(h.manager.sessionSummary(appSessionId)?.interruptReason, 'Stopped');
  assert.equal(ended.mock.callCount(), 0);
});

test('an archived worker with older Project tools cannot continue or reopen on send', async (t) => {
  const { h, runtime, worker, projects, id, appSessionId } = await runningWorker(t);
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  await h.manager.retireSession(appSessionId);
  await h.manager['registry'].updateStoredSummary(appSessionId, { projectTools: 'worker-4' });
  await projects.archive(id, true);
  const resumed = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [resumed]);
  const summary = h.manager.sessionSummary(appSessionId);
  assert.equal(summary?.projectTools, 'worker-4');
  await h.handle({ type: 'session.send', appSessionId, text: 'Too late' });
  assert.deepEqual(resumed.prompts, []);
  assert.equal(h.runtime.loadCalls.length, 0);
  assert.equal(h.manager.isSessionLive(appSessionId), false);
  const refusal = runtime.refusedTurn(appSessionId, summary.projectTools);
  assert.match(refusal ?? '', /Project worker is no longer active/);
  assert.equal(errorEvents(h.events).at(-1)?.message, refusal);
  assert.equal(await runtime.mayContinue(appSessionId, summary.projectTools), false);
});

test('a worker finishing during manual resume cannot take the turn even with retained ports', async (t) => {
  const { h, worker, projects, id, appSessionId } = await runningWorker(t);
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  await h.manager.retireSession(appSessionId);
  const resumed = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [resumed]);
  const loading = h.runtime.deferNextLoad();
  const send = h.handle({ type: 'session.send', appSessionId, text: 'Too late' });
  await h.runtime.waitForLoad(worker.sessionId);
  try {
    assert.ok(h.runtime.loadCalls.at(-1)?.handlers.extraEnv?.DROIDEX_PORT_RANGE);
    await projects.releaseWorker(id, 'W1', 'done');
  } finally {
    loading.resolve();
  }
  await send;
  assert.deepEqual(resumed.prompts, []);
  assert.match(errorEvents(h.events).at(-1)?.message ?? '', /W1 has finished/);
});

test('a worker finishing during context relaunch cannot receive waiting sends without ports', async (t) => {
  const { h, worker, projects, id, appSessionId } = await runningWorker(t);
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  const live = h.manager['registry'].getLive(appSessionId);
  assert.ok(live);
  live.restartBeforeNextTurn = true;
  const resumed = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [resumed]);
  const closing = worker.deferNextClose();
  const send = h.handle({ type: 'session.send', appSessionId, text: 'Too late' });
  await closing.entered;
  try {
    await h.handle({ type: 'session.send', appSessionId, text: 'Also too late' });
    await projects.releaseWorker(id, 'W1', 'done');
  } finally {
    closing.resolve();
  }
  await send;
  assert.equal(h.runtime.loadCalls.at(-1)?.handlers.extraEnv?.DROIDEX_PORT_RANGE, undefined);
  assert.deepEqual(resumed.prompts, []);
  assert.match(errorEvents(h.events).at(-1)?.message ?? '', /W1 has finished/);
});

test('a replacement worker leaves the old chat readable but unable to reopen', async (t) => {
  const { h, runtime, worker, call, record, appSessionId, flush } = await runningWorker(t);
  await call('interrupt_agent', end);
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  const old = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [old]);
  const replacement = new FakeFactorySession('replacement', {}, h.calls);
  h.runtime.createQueue.push(replacement);
  await call('start_agent', { ...start, worker: 'W1' });
  await replacement.waitForPrompts(1);
  await h.waitForIdle();
  assert.equal(record().tasks[0].workers[0].appSessionId, replacement.sessionId);
  const summary = h.manager.sessionSummary(appSessionId);
  assert.equal(summary?.projectTools, 'worker-5');
  await h.handle({ type: 'session.send', appSessionId, text: 'Run again' });
  assert.deepEqual(old.prompts, []);
  assert.match(errorEvents(h.events).at(-1)?.message ?? '', /Project worker is no longer active/);
  assert.equal(await runtime.mayContinue(appSessionId, summary.projectTools), false);
  await h.handle({ type: 'session.resume', appSessionId });
  assert.equal(h.manager.isSessionLive(appSessionId), false);
  await h.handle({ type: 'session.loadHistory', appSessionId });
  assert.ok(h.events.some((e) => e.type === 'session.history' && e.appSessionId === appSessionId));
  assert.equal(h.runtime.loadCalls.length, 0);
  assert.equal(replacement.prompts.length, 1);
  await flush();
});

test('paused and queued workers cannot bypass three occupied slots with a manual turn', async (t) => {
  const { h, runtime, call, projects, id, appSessionId } = await runningWorker(t);
  await call('interrupt_agent', end);
  writeProviderConversation(h.home, appSessionId, 'Implement the change');
  const resumed = new FakeFactorySession(appSessionId, {}, h.calls);
  h.runtime.loadQueue.set(appSessionId, [resumed]);
  await call('update_plan', {
    ...plan,
    base_version: (await projects.readPlan(id))?.version,
    tasks: plan.tasks.map((task) => ({ ...task, harness: 'droid' })),
  });
  const workers = ['T2', 'T3', 'T4'].map((task) => new FakeFactorySession(task, {}, h.calls));
  h.runtime.createQueue.push(...workers);
  for (const worker of workers) {
    await call('start_agent', { ...start, task: worker.sessionId });
    await worker.waitForPrompts(1);
    assert.ok(h.runtime.createCalls.at(-1)?.extraEnv?.DROIDEX_PORT_RANGE);
  }
  const streams = workers.map((worker) => worker.deferNextStream());
  const turns = workers.map(({ sessionId }) =>
    h.handle({ type: 'session.send', appSessionId: sessionId, text: 'Keep working' }),
  );
  try {
    await Promise.all(workers.map((worker) => worker.waitForPrompts(2)));
    for (const state of ['paused', 'queued']) {
      if (state === 'queued') await call('start_agent', { ...start, worker: 'W1' });
      await h.handle({ type: 'session.send', appSessionId, text: 'Run again' });
      assert.deepEqual(resumed.prompts, []);
      assert.match(errorEvents(h.events).at(-1)?.message ?? '', new RegExp(`W1 is ${state}`));
      assert.equal(h.runtime.loadCalls.length, 0);
      assert.equal(h.manager.isSessionLive(appSessionId), false);
      assert.ok(workers.every((worker) => h.manager.sessionSummary(worker.sessionId)?.streaming));
      assert.match(await call('list_agents', {}), /"running":3/);
      assert.equal(await runtime.mayContinue(appSessionId), false);
      const entry = await runtime.serve({ id: appSessionId, isCurrent: () => true });
      assert.ok(entry?.retainWorkerPorts);
      await assert.rejects(entry.retainWorkerPorts(), /no longer active/);
    }
  } finally {
    for (const stream of streams) stream.resolve();
    await Promise.all(turns);
    await h.waitForIdle();
  }
});

test('Auto-fix cannot wake an unported paused worker alongside three running workers', async (t) => {
  const { h, runtime, projects, id, call, appSessionId, worker } = await runningWorker(t);
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  const resumed = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [resumed]);
  await h.manager.retireSession(appSessionId);
  await projects.releaseWorker(id, 'W1', 'paused');
  for (const name of ['second', 'third', 'fourth']) {
    const other = new FakeFactorySession(name, {}, h.calls);
    h.runtime.createQueue.push(other);
    await call('start_agent', start);
    await other.waitForPrompts(1);
  }
  assert.match(await call('list_agents', {}), /"running":3/);
  const loads = h.runtime.loadCalls.length;
  assert.deepEqual(await runtime.autoFix(appSessionId, 'Fix CI', () => true), {
    status: 'cancelled',
  });
  assert.equal(h.runtime.loadCalls.length, loads);
  assert.deepEqual(resumed.prompts, []);
  assert.equal(h.manager.isSessionLive(appSessionId), false);
});

async function watchedWorker(t: Parameters<typeof runningWorker>[0]) {
  const fixture = await runningWorker(t);
  const { h, runtime, appSessionId } = fixture;
  const view = {
    url: 'https://github.com/o/r/pull/1',
    number: 1,
    state: 'OPEN',
    headRefOid: 'a',
    author: { login: 'owner' },
    isDraft: false,
    mergeable: 'UNKNOWN',
    reviewDecision: null,
    statusCheckRollup: [],
  };
  const pullRequest = {
    comments: { nodes: [] },
    reviews: { nodes: [] },
    reviewThreads: { nodes: [] },
  };
  const store = new PrAutoFixStore(h.home);
  const watches = new PrAutoFixService(
    store,
    {
      cwd: (target) => (runtime.autoFixTarget(target) ? h.manager.projectFolder(target) : null),
      canRunOutsideWatch: () => true,
      emit: () => undefined,
      deliver: (target, prompt, current) => runtime.autoFix(target, prompt, current),
    },
    async ([command]) =>
      JSON.stringify(command === 'api' ? { data: { repository: { pullRequest } } } : view),
  );
  Object.assign(h.manager, { prAutoFix: watches });
  Object.assign(runtime, { prAutoFix: watches });
  t.after(() => watches.close());
  const enable = () =>
    watches.set({ type: 'pr_autofix.set', enabled: true, appSessionId, prUrl: view.url });
  assert.equal((await enable())?.prState, 'OPEN');
  return { ...fixture, watches, store, view, enable };
}

test('a working worker keeps its PR watch but cannot receive Auto-fix while awaiting approval', async (t) => {
  const { h, id, appSessionId, runtime, record, flush, watches } = await watchedWorker(t);
  const command = 'gh pr comment 2';
  const pending = h.manager['interactions'].interactionsFor({ id: appSessionId }).requestApproval({
    request: {
      appSessionId,
      requestId: 'comment',
      kind: 'exec',
      title: 'Run',
      detail: command,
      raw: { command },
      canAlwaysAllow: false,
    },
    confirmationType: 'exec',
  });
  await flush();
  const worker = () => record().tasks[0].workers[0];
  assert.equal(worker().state, 'waiting on you');
  assert.equal(worker().resumeState, 'working');
  await watches.reconcile();
  assert.equal(watches.status(appSessionId)?.enabled, true);
  assert.deepEqual(await runtime.autoFix(appSessionId, 'Fix CI', () => true), {
    status: 'busy',
    retryOn: 'target',
  });
  await runtime.answerGate(id, record().waiting[0].id, 'Deny');
  assert.equal(await pending, 'refuse');
  await flush();
  assert.equal(worker().state, 'working');
  await watches.reconcile();
  assert.equal(watches.status(appSessionId)?.enabled, true);
});

test('a done worker cannot re-enable its watch after retiring during a disable', async (t) => {
  const { h, worker, runtime, server, served, appSessionId, watches, store } =
    await watchedWorker(t);
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  const closing = worker.deferNextClose();
  await toolCaller(server)('report', { status: 'done', message: 'Ready' });
  await closing.entered;
  closing.resolve();
  await h.manager['lifecycle'].waitForPendingClose(appSessionId);
  const resumed = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [resumed]);
  const turn = resumed.deferNextStream();
  const wake = runtime.autoFix(appSessionId, 'Fix CI', () => true);
  await resumed.waitForPrompts(1);
  const leased = served.get('worker')?.server;
  assert.ok(leased);
  const release = deferred();
  const save = store.save.bind(store);
  t.mock.method(
    store,
    'save',
    async (...args: Parameters<typeof save>) => {
      await release.promise;
      return save(...args);
    },
    { times: 1 },
  );
  const disable = watches.set({ type: 'pr_autofix.set', appSessionId, enabled: false });
  const enable = toolCaller(leased)('pr_watch_set', { enabled: true }, /no longer the worker/);
  turn.resolve();
  try {
    const receipt = await wake;
    assert.equal(receipt.status, 'accepted');
    await receipt.settled;
    assert.equal(h.manager.isSessionLive(appSessionId), false);
  } finally {
    release.resolve();
  }
  await Promise.all([disable, enable]);
  assert.equal(watches.status(appSessionId)?.enabled, false);
  assert.equal(store.load()[0]?.watch.enabled, false);
});

test('an open PR can wake a done worker, but stops on archive or worker stop', async (t) => {
  const {
    h,
    id,
    runtime,
    projects,
    worker,
    server,
    served,
    appSessionId,
    call,
    record,
    flush,
    watches,
    view,
    enable,
  } = await watchedWorker(t);
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  const closing = worker.deferNextClose();
  await toolCaller(server)('report', { status: 'done', message: 'Ready for review' });
  await closing.entered;
  closing.resolve();
  await h.manager['lifecycle'].waitForPendingClose(appSessionId);
  assert.equal(h.manager.isSessionLive(appSessionId), false);
  assert.ok(runtime.autoFixTarget(appSessionId));
  assert.equal(h.manager.projectFolder(appSessionId), watches.status(appSessionId)?.repoCwd);
  await watches.reconcile();
  assert.equal(watches.status(appSessionId)?.enabled, true);
  const resumed = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [resumed]);
  view.mergeable = 'CONFLICTING';
  const turn = resumed.deferNextStream();
  const check = watches.check(appSessionId);
  await resumed.waitForPrompts(1);
  const resumedServer = served.get('worker')?.server;
  assert.ok(resumedServer);
  const workerCall = toolCaller(resumedServer);
  await t.test('the leased done worker can inspect its watch but cannot report again', async () => {
    assert.ok((await workerCall('pr_watch_status', {})).includes(view.url));
    await workerCall('report', { status: 'working' }, /no longer the worker/);
  });
  const live = h.manager['registry'].getLive(appSessionId);
  assert.ok(live);
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const ask = (requestId: string, command: string) =>
    interactions.requestApproval({
      request: {
        appSessionId,
        requestId,
        kind: 'exec',
        title: 'Run',
        detail: command,
        raw: { command },
        canAlwaysAllow: false,
      },
      confirmationType: 'exec',
    });
  await t.test('Full access still requires user approval for gh pr comment', async () => {
    await live.session.setAutonomy('high');
    assert.equal(live.session.autonomy, 'high');
    const gated = ask('release', 'gh pr comment 2');
    await flush();
    assert.equal(record().waiting[0]?.kind, 'gate');
    await call('answer_agent', { task: 'T1', request_id: 'release', decision: 'allow' }, /user/);
    await runtime.answerGate(id, record().waiting[0].id, 'Deny');
    assert.equal(await gated, 'refuse');
    await flush();
  });
  await t.test('a full-access worker asks the lead for ungated permissions', async () => {
    const pending = ask('inspect', 'git status');
    await flush();
    assert.ok(record().inbox.some((wake) => wake.nativeRequest?.requestId === 'inspect'));
    assert.match(await call('list_agents', {}), /"request_id":"inspect".*"gated":false/);
    await call('answer_agent', { task: 'T1', request_id: 'inspect', decision: 'allow' });
    assert.equal(await pending, 'proceed_once');
  });
  await t.test('answer_agent reports whether a denial note reached the live turn', async () => {
    const denied = ask('revise', 'git diff');
    await flush();
    const steer = t.mock.method(h.runtime, 'steer', async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      return true;
    });
    const accepted = await call('answer_agent', {
      task: 'T1',
      request_id: 'revise',
      decision: 'deny',
      text: 'Use a smaller fix.',
    });
    assert.equal(await denied, 'refuse');
    await flush();
    assert.equal(steer.mock.calls.at(-1)?.arguments[0], resumed);
    assert.equal(steer.mock.calls.at(-1)?.arguments[1], 'From the lead:\n\nUse a smaller fix.');
    steer.mock.mockImplementation(async () => false);
    const declined = ask('retry', 'git diff');
    await flush();
    const result = await call('answer_agent', {
      task: 'T1',
      request_id: 'retry',
      decision: 'deny',
      text: 'Try another approach.',
    });
    assert.equal(await declined, 'refuse');
    assert.match(result, /"note_delivered":false/);
    assert.match(result, /"note_warning":".*not delivered/);
    assert.match(accepted, /"note_delivered":true/);
    for (const outcome of ['unconfirmed', 'error'] as const) {
      t.mock.method(
        live.session,
        'steer',
        async () => {
          if (outcome === 'error') throw new Error('Timed out');
          return outcome;
        },
        { times: 1 },
      );
      const uncertain = ask(outcome, 'git diff');
      await flush();
      const reply = await call('answer_agent', {
        task: 'T1',
        request_id: outcome,
        decision: 'deny',
        text: 'Try another approach.',
      });
      assert.equal(await uncertain, 'refuse');
      assert.match(reply, /"note_delivered":"unconfirmed"/);
      assert.match(
        reply,
        /delivery of the denial note could not be confirmed; it may have reached the worker/,
      );
    }
    assert.equal(live.turn.pendingSends.length, 0);
    steer.mock.restore();
  });
  await t.test(
    'a done worker’s Auto-fix form wakes the lead and accepts answer_agent',
    async () => {
      const form = mcpElicitation(
        {
          mode: 'form',
          message: 'Resolve conflict',
          requestedSchema: {
            properties: {
              colors: {
                type: 'array',
                minItems: 2,
                maxItems: 2,
                items: { type: 'string', enum: ['red', 'blue', 'green'] },
              },
            },
            required: ['colors'],
          },
        },
        h.manager['interactions'].interactionsFor({ id: appSessionId }),
      );
      await flush();
      const request = record().inbox.find((wake) => wake.nativeRequest)?.nativeRequest;
      assert.equal(record().tasks[0].workers[0].state, 'done');
      assert.ok(request);
      assert.ok((await call('list_agents', {})).includes(JSON.stringify(request.requestId)));
      await call(
        'message_agent',
        { task: 'T1', sender: 'lead', text: 'Continue' },
        /no running worker/,
      );
      const answer = (text: string, refusal?: RegExp) =>
        call('answer_agent', { task: 'T1', request_id: request.requestId, text }, refusal);
      await answer('red', /at least 2/);
      await answer('red, red', /at least 2/);
      await answer('red, yellow', /yellow/);
      await answer('red, blue, green', /at most 2/);
      await answer('red, blue');
      assert.deepEqual(await form, { action: 'accept', content: { colors: ['red', 'blue'] } });
    },
  );
  turn.resolve();
  const updated = await check;
  assert.equal(updated?.wakesUsed, 1, JSON.stringify(updated));
  await h.waitForIdle();
  await workerCall('pr_watch_status', {}, /no longer the worker/);
  assert.equal(resumed.prompts.length, 1);
  assert.match(resumed.prompts[0], /Merge conflict/);
  assert.equal(watches.status(appSessionId)?.enabled, true);
  assert.deepEqual(errorEvents(h.events), []);
  await h.handle({ type: 'session.send', appSessionId, text: 'One more change' });
  assert.match(errorEvents(h.events).at(-1)?.message ?? '', /W1 has finished/);
  assert.equal(resumed.prompts.length, 1);
  await h.handle({ type: 'session.close', appSessionId });
  assert.equal(watches.status(appSessionId), null);
  view.mergeable = 'UNKNOWN';
  assert.equal((await enable())?.enabled, true);
  await projects.archive(id, true);
  await watches.reconcile();
  assert.equal(watches.status(appSessionId), null);
  await projects.archive(id, false);
  assert.equal((await enable())?.enabled, true);
  await projects.releaseWorker(id, 'W1', 'stopped');
  await watches.reconcile();
  assert.equal(watches.status(appSessionId), null);
  assert.deepEqual(await runtime.autoFix(appSessionId, 'Fix CI', () => true), {
    status: 'cancelled',
  });
});

test('Codex worker escalations reach a gate and MCP questions reach the lead', async (t) => {
  const { h, appSessionId, record, flush, runtime, id, call } = await runningWorker(t);
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const { client, requests } = fakeClient(() => undefined);
  const prompts = new OpenPrompts(appSessionId, interactions);
  prompts.register(
    client,
    () => undefined,
    () => true,
    () => false,
  );
  const approve = requests.get('item/permissions/requestApproval');
  const elicit = requests.get('mcpServer/elicitation/request');
  assert.ok(approve && elicit);
  const network = { enabled: true };
  const request = { reason: 'Fetch dependencies', permissions: { network, fileSystem: null } };
  for (const decision of ['Approve', 'Deny'] as const) {
    const pending: Promise<unknown> = approve(request);
    await flush();
    assert.equal(record().waiting[0]?.kind, 'gate');
    await runtime.answerGate(id, record().waiting[0].id, decision);
    assert.deepEqual(await pending, {
      permissions: decision === 'Approve' ? { network } : {},
      scope: 'turn',
    });
    await flush();
  }
  const form = elicit({
    mode: 'form',
    message: 'Settings',
    requestedSchema: {
      type: 'object',
      properties: { count: { type: 'integer' } },
      required: ['count'],
    },
  });
  await flush();
  const question = record().inbox[0]?.nativeRequest;
  assert.ok(question);
  await call('answer_agent', { task: 'T1', request_id: question.requestId, text: '3' });
  assert.deepEqual(await form, { action: 'accept', content: { count: 3 }, _meta: null });
  await flush();
  const url = {
    mode: 'url',
    message: 'Link account',
    url: 'https://example.org/link',
    elicitationId: 'link',
  };
  assert.deepEqual(await elicit(url), { action: 'cancel', content: null, _meta: null });
  await flush();
  assert.equal(
    record().inbox.some((wake) => wake.nativeRequest),
    false,
  );
  const denied = approve(request);
  prompts.cancel();
  assert.deepEqual(await denied, { permissions: {}, scope: 'turn' });
  await flush();
});

test('rescue prefers Haiku over a pricier low-cost Mini with an earlier reset', async (t) => {
  const limits = testLimits((provider) => ({
    meters: [
      {
        id: 'five',
        window: 'five_hour',
        usedPercent: 20,
        resetsAt: Date.now() + (provider === 'codex' ? 60_000 : 600_000),
      },
    ],
  }));
  const { h, runtime } = await projectRuntime([], limits);
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  let model = 'claude-haiku-5-5';
  let rival = 'gpt-5.4-mini';
  t.mock.method(h.manager.chatLaunches, 'catalog', async () => [
    { provider: 'codex', readiness: 'ready', defaultModelId: rival, models: [] },
    { provider: 'claude', readiness: 'ready', defaultModelId: model, models: [] },
    {
      provider: 'devin',
      readiness: 'ready',
      defaultModelId: 'auto',
      models: [{ id: 'auto', costTier: 'free' }],
    },
  ]);
  const choice = await runtime['rescueHarness']();
  assert.equal(choice?.model, 'claude-haiku-5-5');
  assert.equal(choice.cost, 'low');
  rival = 'gpt-5.4';
  for (const [alias, rate] of [
    ['haiku', 100_000],
    ['claude-haiku-4-5', 1_000_000],
  ] as const) {
    model = alias;
    const price = classifyModelCost(alias);
    assert.equal(price.cost, 'low');
    assert.equal(price.inputMicrousdPerMtok, rate);
    assert.equal((await runtime['rescueHarness']())?.model, alias);
  }
  assert.equal(classifyModelCost('sonnet').cost, 'medium');
  assert.equal(classifyModelCost('opus').cost, 'high');
});
