import assert from 'node:assert/strict';
import test from 'node:test';

import { git } from '../gitWorktrees.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { plan, start, toolCaller } from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';

async function gateWorker(t: test.TestContext) {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  await git(h.home, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
  const worker = new FakeFactorySession('worker', {}, h.calls);
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls), worker);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, 'Ship it', () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const call = toolCaller(lead);
  await call('update_plan', {
    ...plan,
    tasks: plan.tasks.slice(0, 2).map((task) => ({ ...task, harness: 'droid' })),
  });
  await call('start_agent', start);
  await worker.waitForPrompts(1);
  await h.waitForIdle();
  const record = () => projects.leadRecord(id);
  const appSessionId = record().tasks[0].workerAppSessionId;
  const server = served.get('worker')?.server;
  assert.ok(server && appSessionId);
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const flush = () => projects.readFile(id, 'TEAM.md');
  const ask = (requestId: string, command?: string, raw: unknown = { command }) => {
    const kind = command ? 'exec' : 'other';
    return interactions.requestApproval({
      request: {
        appSessionId,
        requestId,
        kind,
        title: command ? 'Run' : 'Tool',
        detail: command ?? '',
        raw,
        canAlwaysAllow: false,
      },
      confirmationType: kind,
    });
  };
  const answer = (decision: 'Approve' | 'Deny') =>
    runtime.answerGate(id, record().waiting[0].id, decision);
  const requestGate = async (decision: 'Approve' | 'Deny') => {
    await toolCaller(server)('request_gate', {
      kind: 'deploy',
      what: 'release v2',
      why: 'Ready',
      command: 'vercel  --prod',
    });
    const count = worker.prompts.length;
    await answer(decision);
    await worker.waitForPrompts(count + 1);
    await h.waitForIdle();
    return worker.prompts.at(-1);
  };
  return {
    h,
    id,
    runtime,
    projects,
    call,
    record,
    ask,
    flush,
    appSessionId,
    interactions,
    answer,
    requestGate,
  };
}

test('a readable worker permission wakes the lead, which can allow once or deny', async (t) => {
  const { call, record, ask, flush } = await gateWorker(t);
  for (const decision of ['allow', 'deny']) {
    const pending = ask(decision, 'git status');
    await flush();
    assert.equal(record().inbox[0]?.nativeRequest?.requestId, decision);
    assert.deepEqual(record().waiting, []);
    assert.match(await call('list_agents', {}), /"gated":false/);
    await call('answer_agent', { task: 'T1', request_id: decision, decision });
    assert.equal(await pending, decision === 'allow' ? 'proceed_once' : 'refuse');
    await flush();
    assert.deepEqual(record().inbox, []);
  }
});

test('only the user can answer gated and opaque prompts, including pushes to origin HEAD', async (t) => {
  const { call, record, ask, flush, answer, runtime, id, appSessionId } = await gateWorker(t);
  for (const [kind, command, decision] of [
    ['deploy', 'vercel --prod', 'Approve'],
    ['merge-to-main', 'git push origin trunk', 'Deny'],
    ['delete', 'rm -rf /tmp/outside', 'Deny'],
    ['unreadable', undefined, 'Approve'],
  ] as const) {
    const pending = ask(kind, command);
    await flush();
    const [item] = record().waiting;
    assert.equal(item.kind, 'gate');
    assert.deepEqual(item.options, ['Approve', 'Deny']);
    assert.equal(record().tasks[0].state, 'waiting on you');
    assert.deepEqual(record().inbox, []);
    assert.match(await call('list_agents', {}), /"gated":true/);
    const refusal = await call(
      'answer_agent',
      { task: 'T1', request_id: kind, decision: 'allow' },
      /waits for the user/,
    );
    assert.equal(
      refusal,
      command
        ? `This is a gated step (${kind}: \`${command}\`). It waits for the user in Waiting on you.`
        : "DROIDEX can't read what T1's harness is asking, so it waits for the user.",
    );
    await assert.rejects(
      runtime['answerWorker']('lead', appSessionId, kind, { decision: 'deny' }, () => true),
      /waits for the user/,
    );
    await answer(decision);
    assert.equal(await pending, decision === 'Approve' ? 'proceed_once' : 'refuse');
    await assert.rejects(runtime.answerGate(id, item.id, 'Approve'), /already answered/);
    assert.equal(record().tasks[0].state, 'working');
    assert.deepEqual(record().waiting, []);
    assert.deepEqual(record().inbox, []);
  }
});

test('overlapping prompts wait in order and one tap resolves only one request', async (t) => {
  const { ask, record, flush, answer } = await gateWorker(t);
  const first = ask('first', 'vercel --prod');
  const second = ask('second', 'gh pr merge');
  await flush();
  assert.equal(record().waiting.length, 1);
  assert.match(record().waiting[0].text, /vercel --prod/);
  await answer('Approve');
  assert.equal(await first, 'proceed_once');
  await flush();
  assert.equal(record().tasks[0].state, 'waiting on you');
  assert.equal(record().waiting.length, 1);
  assert.match(record().waiting[0].text, /gh pr merge/);
  await answer('Deny');
  assert.equal(await second, 'refuse');
  assert.equal(record().tasks[0].state, 'working');
});

test('inline answers, cancellation and close retire only their own prompt gates', async (t) => {
  const { h, id, projects, runtime, appSessionId, record, ask, flush, interactions } =
    await gateWorker(t);
  const question = await projects.askQuestion(id, 'Where?', ['A', 'B'], 'T1', () => undefined);
  const inline = ask('inline', 'gh pr merge');
  await flush();
  const gate = record().waiting[0];
  assert.equal(gate.kind, 'gate');
  await h.handle({
    type: 'approval.respond',
    appSessionId,
    requestId: 'inline',
    outcome: 'refuse',
  });
  assert.equal(await inline, 'refuse');
  await assert.rejects(runtime.answerGate(id, gate.id, 'Approve'), /already answered/);
  assert.deepEqual(
    record().waiting.map((item) => item.id),
    [question.waitingId],
  );
  assert.equal(record().tasks[0].state, 'waiting on you');
  await projects.answerQuestion(id, question.waitingId);
  const cancelled = ask('cancelled', 'vercel');
  interactions.cancelPending();
  assert.equal(await cancelled, 'cancel');
  await flush();
  assert.deepEqual(record().waiting, []);
  void ask('close', 'npm publish');
  await flush();
  assert.equal(record().waiting.length, 1);
  await h.handle({ type: 'session.close', appSessionId });
  await flush();
  assert.deepEqual(record().waiting, []);
  assert.equal(record().tasks[0].state, 'working');
});

test('a gate approves one normalized command before any card or wake and never an entire bundle', async (t) => {
  const { h, requestGate, ask, flush, record, answer, interactions } = await gateWorker(t);
  assert.equal(
    await requestGate('Approve'),
    'From DROIDEX, not the user:\n\nApproved by the user: release v2. Run it once.',
  );
  const cards = () => h.events.filter((event) => event.type === 'approval.requested');
  assert.equal(await ask('first', '  vercel\t--prod  '), 'proceed_once');
  assert.deepEqual(cards(), []);
  assert.deepEqual(record().inbox, []);
  const second = ask('second', 'vercel --prod');
  await flush();
  assert.equal(cards().length, 1);
  await answer('Deny');
  assert.equal(await second, 'refuse');
  await requestGate('Approve');
  const bundled = ask('bundle', 'vercel --prod', {
    toolUses: [
      { details: { type: 'exec', fullCommand: 'vercel --prod' } },
      { details: { type: 'exec', command: 'pwd' } },
    ],
  });
  await flush();
  assert.equal(record().waiting.length, 1);
  interactions.cancelPending();
  assert.equal(await bundled, 'cancel');
  const afterCancel = ask('after-cancel', 'vercel --prod');
  await flush();
  await answer('Deny');
  assert.equal(await afterCancel, 'refuse');
});

test('denial, different commands, expiry and archive never authorize a worker command', async (t) => {
  const { requestGate, ask, flush, record, answer, projects, id } = await gateWorker(t);
  const check = async (requestId: string, command = 'vercel --prod') => {
    const pending = ask(requestId, command);
    await flush();
    assert.equal(record().waiting[0]?.kind, 'gate');
    await answer('Deny');
    assert.equal(await pending, 'refuse');
  };
  assert.equal(await requestGate('Deny'), 'From DROIDEX, not the user:\n\nDenied by the user.');
  await check('denied');
  await requestGate('Approve');
  await check('different', 'vercel --prod --force');
  await requestGate('Approve');
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 30 * 60_000 + 1);
  await check('expired');
  clock.mock.restore();
  await requestGate('Approve');
  await projects.archive(id, true);
  await projects.archive(id, false);
  await check('archived');
});
