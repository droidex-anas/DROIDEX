import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenPrompts } from '../providers/codex/codexApprovals.js';
import { fakeClient } from '../providers/codex/codexTestSupport.js';
import { PrAutoFixService } from '../pullRequests/PrAutoFixService.js';
import { PrAutoFixStore } from '../pullRequests/prAutoFixStore.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { writeProviderConversation } from '../testing/historyCharacterizationSupport.js';
import { testLimits, toolCaller } from '../testing/leadToolFixture.js';
import { projectRuntime, runningWorker } from '../testing/projectRuntimeFixture.js';
import { errorEvents } from '../testing/sessionManagerTestContext.js';

test('an open PR can wake a done worker, but stops on archive or worker stop', async (t) => {
  const { h, id, runtime, projects, worker, server, appSessionId } = await runningWorker(t);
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
  const updated = await watches.check(appSessionId);
  assert.equal(updated?.wakesUsed, 1, JSON.stringify(updated));
  await h.waitForIdle();
  assert.match(resumed.prompts[0], /Merge conflict/);
  assert.deepEqual(errorEvents(h.events), []);
  await h.handle({ type: 'session.send', appSessionId, text: 'One more change' });
  assert.match(errorEvents(h.events).at(-1)?.message ?? '', /W1 has finished/);
  assert.equal(resumed.prompts.length, 1);
  await projects.archive(id, true);
  await watches.reconcile();
  assert.equal(watches.status(appSessionId), null);
  await projects.archive(id, false);
  view.mergeable = 'UNKNOWN';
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
    () => false,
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
  const link = elicit(url);
  await flush();
  assert.match(await call('list_agents', {}), /example\.org\/link/);
  const linkRequest = record().inbox[0]?.nativeRequest;
  assert.ok(linkRequest);
  await call('answer_agent', { task: 'T1', request_id: linkRequest.requestId, text: 'Continue' });
  assert.deepEqual(await link, { action: 'accept', content: null, _meta: null });
  const cancelled = elicit(url);
  prompts.cancel();
  assert.deepEqual(await cancelled, { action: 'cancel', content: null, _meta: null });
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
  t.mock.method(h.manager.chatLaunches, 'catalog', async () => [
    { provider: 'codex', readiness: 'ready', defaultModelId: 'gpt-5.4-mini', models: [] },
    { provider: 'claude', readiness: 'ready', defaultModelId: 'claude-haiku-5-5', models: [] },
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
});
