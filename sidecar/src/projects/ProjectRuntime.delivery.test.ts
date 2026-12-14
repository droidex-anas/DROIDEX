import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenPrompts } from '../providers/codex/codexApprovals.js';
import { fakeClient } from '../providers/codex/codexTestSupport.js';
import { mcpElicitation } from '../providers/mcpElicitation.js';
import { PrAutoFixService } from '../pullRequests/PrAutoFixService.js';
import { PrAutoFixStore } from '../pullRequests/prAutoFixStore.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { writeProviderConversation } from '../testing/historyCharacterizationSupport.js';
import { testLimits, toolCaller } from '../testing/leadToolFixture.js';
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

test('an open PR can wake a done worker, but stops on archive or worker stop', async (t) => {
  const { h, id, runtime, projects, worker, server, appSessionId, call, record, flush } =
    await runningWorker(t);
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
  const watches = new PrAutoFixService(
    new PrAutoFixStore(h.home),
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
  t.after(() => watches.close());
  const enable = () =>
    watches.set({ type: 'pr_autofix.set', enabled: true, appSessionId, prUrl: view.url });
  assert.equal((await enable())?.prState, 'OPEN');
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
  await t.test(
    'a done worker’s Auto-fix form wakes the lead and accepts answer_agent',
    async () => {
      const form = mcpElicitation(
        {
          mode: 'form',
          message: 'Resolve conflict',
          requestedSchema: { properties: { branch: { type: 'string' } }, required: ['branch'] },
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
      await call('answer_agent', { task: 'T1', request_id: request.requestId, text: 'main' });
      assert.deepEqual(await form, { action: 'accept', content: { branch: 'main' } });
    },
  );
  turn.resolve();
  const updated = await check;
  assert.equal(updated?.wakesUsed, 1, JSON.stringify(updated));
  await h.waitForIdle();
  assert.match(resumed.prompts[0], /Merge conflict/);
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
