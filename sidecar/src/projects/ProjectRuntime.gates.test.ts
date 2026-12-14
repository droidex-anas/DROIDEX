import assert from 'node:assert/strict';
import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { ElicitationSchema } from '@agentclientprotocol/sdk/unstable';
import type { ServerEvent } from '@droidex/protocol';

import { git } from '../gitWorktrees.js';
import { openCodeElicitation } from '../providers/opencode/opencodePermissions.js';
import { ProviderTranscriptFile } from '../providers/ProviderTranscriptFile.js';
import { deferred } from '../testing/deferred.js';
import { FakeFactorySession, fakeProviderSession } from '../testing/fakeFactoryRuntime.js';
import { writeProviderConversation } from '../testing/historyCharacterizationSupport.js';
import { plan, start, toolCaller } from '../testing/leadToolFixture.js';
import {
  initWorktreeRepo,
  projectRuntime,
  runningWorker,
} from '../testing/projectRuntimeFixture.js';
import { historicalSummary } from '../testing/sessionManagerTestContext.js';
import { createProjectCommandHandler } from './bridge.js';
import { ProjectFolder } from './projectFolder.js';
import { ProjectRuntime } from './ProjectRuntime.js';
import { ProjectService } from './ProjectService.js';
import { ProjectStore } from './projectStore.js';
import { createThreadWorkspace } from './threadWorkspace.js';

async function gateWorker(t: test.TestContext) {
  const context = await runningWorker(t);
  const { h, runtime, id, worker, record, appSessionId, server, flush } = context;
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const elicit = async (requestedSchema: ElicitationSchema) => {
    const form = openCodeElicitation(
      { mode: 'form', sessionId: appSessionId, message: 'Settings', requestedSchema },
      interactions,
    );
    const event = h.events.findLast((e) => e.type === 'question.requested');
    assert.ok(event?.type === 'question.requested');
    await flush();
    return { form, formId: event.question.requestId };
  };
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
  const worktree = h.manager.sessionSummary(appSessionId)?.cwd;
  assert.ok(worktree);
  const openGate = (command = 'vercel --prod', refusal?: RegExp) =>
    toolCaller(server)(
      'request_gate',
      { kind: 'deploy', what: 'release v2', why: 'Ready', command },
      refusal,
    );
  const requestGate = async (decision: 'Approve' | 'Deny', command?: string) => {
    await openGate(command);
    const count = worker.prompts.length;
    await answer(decision);
    await worker.waitForPrompts(count + 1);
    await h.waitForIdle();
    return worker.prompts.at(-1);
  };
  return {
    ...context,
    ask,
    elicit,
    interactions,
    answer,
    requestGate,
    openGate,
    worktree,
  };
}

test('a lead answers a v2 choice and custom companion with one reply', async (t) => {
  const { call, flush, elicit } = await gateWorker(t);
  for (const [reply, content] of [
    [{ option: 'red' }, { color: 'red' }],
    [{ text: 'blue' }, { color: 'blue' }],
    [{ text: 'green' }, { color_custom: 'green' }],
  ] as const) {
    const { form, formId } = await elicit({
      properties: {
        color: {
          type: 'string',
          title: 'Color',
          description: 'Which color?',
          enum: ['red', 'blue'],
        },
        color_custom: { type: 'string' },
      },
      required: ['color'],
    });
    assert.match(await call('list_agents', {}), /Which color/);
    await call('answer_agent', { task: 'T1', request_id: formId, ...reply });
    assert.deepEqual(await form, { action: 'accept', content });
    await flush();
  }
});

test('answer_agent preserves exact choices and rejects unmatched blank form lines', async (t) => {
  const { call, elicit, flush } = await gateWorker(t);
  const { form, formId } = await elicit({
    type: 'object',
    properties: {
      color: { type: 'string', enum: [' red ', 'red'] },
      spacing: { type: 'string', enum: ['   ', 'none'] },
      name: { type: 'string' },
    },
    required: ['color', 'spacing', 'name'],
  });
  const answer = (text: string, refusal?: RegExp) =>
    call('answer_agent', { task: 'T1', request_id: formId, text }, refusal);
  await answer(' red \n  \nSample', /one non-empty line/);
  await answer(' red \n   \n   ', /one non-empty line/);
  await answer(' red \r\n   \r\nSample');
  assert.deepEqual(await form, {
    action: 'accept',
    content: { color: ' red ', spacing: '   ', name: 'Sample' },
  });
  await flush();
  const blank = await elicit({
    type: 'object',
    properties: { spacing: { type: 'string', enum: ['   ', 'none'] }, note: { type: 'string' } },
    required: ['spacing'],
  });
  await call('answer_agent', { task: 'T1', request_id: blank.formId, text: '   \n' });
  assert.deepEqual(await blank.form, { action: 'accept', content: { spacing: '   ' } });
  await flush();
});

test('invalid typed answers leave the native question pending for a lead retry', async (t) => {
  const { h, call, flush, appSessionId, elicit } = await gateWorker(t);
  const { form, formId } = await elicit({
    type: 'object',
    properties: {
      count: { type: 'integer' },
      ratio: { type: 'number' },
      enabled: { type: 'boolean' },
      color: { type: 'string', enum: ['red', 'blue'] },
      optionalCount: { type: 'integer' },
    },
    required: ['count', 'ratio', 'enabled', 'color'],
  });
  const answer = (text: string, refusal?: RegExp) =>
    call('answer_agent', { task: 'T1', request_id: formId, text }, refusal);
  for (const [i, invalid] of ['1.2', 'NaN', 'yes', 'green'].entries()) {
    await answer(['2', '0.5', 'true', 'red'].with(i, invalid).join('\n'), new RegExp(invalid));
    assert.ok(h.manager.isQuestionPending(appSessionId, formId));
  }
  await answer('2\n0.5\ntrue\nred');
  assert.deepEqual(await form, {
    action: 'accept',
    content: { count: 2, ratio: 0.5, enabled: true, color: 'red' },
  });
  await flush();
});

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

test('the strip answers both kinds of gate through project.answer, never through the lead', async (t) => {
  const { h, id, runtime, projects, ask, flush, openGate, worker, record } = await gateWorker(t);
  const events: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects, runtime }),
    (event) => events.push(event),
  );
  const tap = async (answer: string) => {
    const requestId = `tap-${String(events.length)}`;
    const waitingId = projects.read(id).waiting[0]?.id;
    await handle({ type: 'project.answer', requestId, projectId: id, waitingId, answer });
    const reply = events.at(-1);
    assert.ok(reply?.type === 'project.result' && reply.requestId === requestId);
    return reply.ok ? 'ok' : reply.error;
  };
  // A prompt only the user may answer shows once, as the gate holding its request.
  const prompt = ask('deploy', 'vercel --prod');
  await flush();
  assert.equal(projects.read(id).waiting[0]?.requestId, 'deploy');
  assert.equal(await tap('Ship it'), 'Answer Approve or Deny.');
  assert.equal(await tap('Deny'), 'ok');
  assert.equal(await prompt, 'refuse');
  await openGate();
  assert.equal(projects.read(id).waiting[0]?.requestId, undefined);
  const count = worker.prompts.length;
  assert.equal(await tap('Approve'), 'ok');
  await worker.waitForPrompts(count + 1);
  await h.waitForIdle();
  assert.match(worker.prompts.at(-1) ?? '', /Approved by the user: release v2\. Run it once\.$/);
  assert.deepEqual(record().waiting, []);
  assert.deepEqual(record().inbox, []);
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
  await projects.answer(id, question.waitingId, 'A');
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

test('a gate approves one exact command before any card or wake and never an entire bundle', async (t) => {
  const { h, requestGate, ask, flush, record, answer, interactions } = await gateWorker(t);
  assert.equal(
    await requestGate('Approve'),
    'From DROIDEX, not the user:\n\nApproved by the user: release v2. Run it once.',
  );
  const cards = () => h.events.filter((event) => event.type === 'approval.requested');
  // The fake worker's brief and gate reply both ended silently before this command.
  await flush();
  const beforeCommand = record().inbox;
  assert.equal(await ask('first', 'vercel --prod'), 'proceed_once');
  assert.deepEqual(cards(), []);
  assert.deepEqual(record().inbox, beforeCommand);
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
  assert.equal(await ask('after-cancel', 'vercel --prod'), 'proceed_once');
});

for (const [mismatch, approved, command] of [
  ['quoted spaces', 'vercel "two  spaces"', 'vercel "two spaces"'],
  ['cwd', 'vercel --prod', 'vercel --prod'],
  ['trailing space', 'vercel --prod ', 'vercel --prod'],
  ['leading space', 'vercel --prod', ' vercel --prod'],
]) {
  test(`changing ${mismatch} cannot spend the approved command`, async (t) => {
    const { requestGate, ask, flush, record, answer, worktree } = await gateWorker(t);
    await requestGate('Approve', approved);
    const cwd = mismatch === 'cwd' ? join(worktree, 'sub') : worktree;
    const pending = ask('different', command, { command, cwd });
    await flush();
    assert.equal(record().waiting[0]?.kind, 'gate');
    await answer('Deny');
    assert.equal(await pending, 'refuse');
    assert.equal(
      await ask('same', approved, { command: approved, cwd: `${worktree}/.` }),
      'proceed_once',
    );
  });
}

test('only shells bound to the session worktree can spend a grant without a cwd', async (t) => {
  const { h, requestGate, ask, record, appSessionId, flush, answer, worktree } =
    await gateWorker(t);
  const summary = h.manager.sessionSummary(appSessionId);
  assert.ok(summary);
  const command = 'npm publish';
  for (const provider of ['opencode', 'codex', 'claude', 'droid', 'devin'] as const) {
    await requestGate('Approve', command);
    const get = t.mock.method(h.manager.chatLaunches, 'get', () => ({ ...summary, provider }));
    const pending = ask(provider, command, { kind: 'execute', rawInput: { command } });
    if (provider === 'opencode' || provider === 'codex') {
      await flush();
      assert.equal(record().waiting[0]?.kind, 'gate');
      await answer('Deny');
      assert.equal(await pending, 'refuse');
      assert.equal(
        await ask(`${provider}-cwd`, command, { command, workdir: worktree }),
        'proceed_once',
      );
    } else {
      assert.equal(await pending, 'proceed_once');
    }
    get.mock.restore();
  }
});

test('implicit pushes use the checkout selected by the prompt or git -C', async (t) => {
  const { h, ask, flush, record, answer, worktree } = await gateWorker(t);
  await git(h.home, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const linked = join(worktree, 'linked');
  await symlink(join(h.home, 'projects'), linked, 'dir');
  for (const [id, command, cwd] of [
    ['cwd', 'git push', h.home],
    ['git-C', `git -C "${h.home}" push`, worktree],
    ['linked-cwd', 'git push', linked],
    ['linked-git-C', `git -C "${linked}" push`, worktree],
  ]) {
    const pending = ask(id, command, { command, cwd });
    await flush();
    assert.match(record().waiting[0]?.text ?? '', /merge to main/);
    await answer('Deny');
    assert.equal(await pending, 'refuse');
  }
});

test('an implicit push uses the branch now checked out in the worker worktree', async (t) => {
  const { ask, flush, record, answer, worktree } = await gateWorker(t);
  await git(worktree, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const pending = ask('push', 'git push');
  await flush();
  assert.match(record().waiting[0]?.text ?? '', /merge to main/);
  await answer('Deny');
  assert.equal(await pending, 'refuse');
});

test('a failed gate save delivers nothing and a committed answer cannot be replayed', async (t) => {
  const { h, id, runtime, openGate, record, worker } = await gateWorker(t);
  const reopen = () => ProjectService.open(join(h.home, 'projects'), () => undefined);
  for (const decision of ['Approve', 'Deny'] as const) {
    await openGate();
    const [{ id: gateId }] = record().waiting;
    const count = worker.prompts.length;
    t.mock.method(ProjectStore.prototype, 'save', () => Promise.reject(new Error('disk full')), {
      times: 1,
    });
    await assert.rejects(runtime.answerGate(id, gateId, decision), /disk full/);
    assert.equal(worker.prompts.length, count);
    assert.equal(record().waiting[0].id, gateId);
    assert.equal((await reopen()).leadRecord(id).waiting[0].id, gateId);
    const retry = decision === 'Approve' ? 'Deny' : 'Approve';
    await runtime.answerGate(id, gateId, retry);
    await h.waitForIdle();
    assert.match(worker.prompts.at(-1) ?? '', retry === 'Approve' ? /Approved/ : /Denied/);
    await assert.rejects(runtime.answerGate(id, gateId, decision), /already answered/);
    await assert.rejects(
      (await reopen()).answerGate(id, gateId, decision, () => Promise.resolve(true)),
      /already answered/,
    );
    assert.equal(worker.prompts.length, count + 1);
  }
});

test('closing a worker retires its explicit gate without resuming the chat', async (t) => {
  const { h, runtime, record, openGate, id, appSessionId, flush, requestGate } =
    await gateWorker(t);
  await requestGate('Approve');
  await openGate('npm publish');
  const [{ id: gateId }] = record().waiting;
  await h.handle({ type: 'session.close', appSessionId });
  await flush();
  assert.deepEqual(record().waiting, []);
  assert.equal(record().tasks[0].workers[0].commandGrants, undefined);
  await assert.rejects(runtime.answerGate(id, gateId, 'Approve'), /already answered/);
  assert.equal(h.manager.isSessionLive(appSessionId), false);
});

test('ending a worker clears its gate and any unspent grant', async (t) => {
  const { call, record, requestGate, openGate } = await gateWorker(t);
  await requestGate('Approve');
  await openGate('npm publish');
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Stop' });
  assert.deepEqual(record().waiting, []);
  assert.equal(record().tasks[0].state, 'paused');
  assert.equal(record().tasks[0].workers[0].commandGrants, undefined);
});

test('a missing worker cannot receive an explicit decision through scheduled delivery', async (t) => {
  const { h, openGate, answer, record } = await gateWorker(t);
  await openGate();
  t.mock.method(h.manager.chatLaunches, 'get', () => undefined);
  const deliver = t.mock.method(h.manager.chatLaunches, 'deliver');
  await assert.rejects(answer('Approve'), /no longer active/);
  assert.equal(deliver.mock.callCount(), 0);
  assert.equal(record().waiting.length, 1);
});

test('idle eviction preserves explicit gates and grants and a decision wakes the worker', async (t) => {
  const { h, appSessionId, requestGate, openGate, record, flush, answer, worker } =
    await gateWorker(t);
  await requestGate('Approve');
  await openGate('npm publish');
  await h.handle({
    type: 'app.backgroundWork',
    tier: 'interactive',
    focusedAppSessionId: 'lead',
    visibleAppSessionIds: ['lead'],
  });
  assert.ok(await h.manager['runtimeRetirement'].releaseIfRetirable(appSessionId));
  await flush();
  assert.equal(h.manager.isSessionLive(appSessionId), false);
  assert.equal(record().waiting[0]?.kind, 'gate');
  assert.match(record().waiting[0]?.text ?? '', /^T1\/W1 wants to deploy/);
  assert.equal(record().tasks[0].workers[0].commandGrants?.[0].command, 'vercel --prod');
  writeProviderConversation(h.home, worker.sessionId, 'Ship it');
  const resumed = new FakeFactorySession(worker.sessionId, {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [resumed]);
  await answer('Deny');
  assert.match(resumed.prompts[0], /Denied by the user/);
  assert.deepEqual(record().waiting, []);
  assert.equal(record().tasks[0].workers[0].commandGrants?.[0].command, 'vercel --prod');
});

test('lead messages and persisted answers reopen an idle-evicted working worker', async (t) => {
  const { h, call, appSessionId, record, worker, runtime } = await gateWorker(t);
  const served = await runtime.serve({ id: appSessionId, isCurrent: () => true });
  assert.ok(served);
  await toolCaller(served.server)('ask', { kind: 'choice', question: 'What next?', options: [] });
  const requestId = record().tasks[0].workers[0].pendingQuestion?.requestId;
  assert.ok(requestId);
  await h.handle({
    type: 'app.backgroundWork',
    tier: 'interactive',
    focusedAppSessionId: 'lead',
    visibleAppSessionIds: ['lead'],
  });
  const evict = async () => {
    await h.waitForIdle();
    assert.ok(await h.manager['runtimeRetirement'].releaseIfRetirable(appSessionId));
    assert.equal(h.manager.isSessionLive(appSessionId), false);
    assert.equal(record().tasks[0].workers[0].state, 'working');
    writeProviderConversation(h.home, worker.sessionId, 'Ship it');
    const resumed = new FakeFactorySession(worker.sessionId, {}, h.calls);
    h.runtime.loadQueue.set(worker.sessionId, [resumed]);
    return resumed;
  };
  const first = await evict();
  await call('message_agent', { task: 'T1', worker: 'W1', sender: 'lead', text: 'Check CI.' });
  assert.equal(first.prompts[0], 'From the lead:\n\nCheck CI.');
  const second = await evict();
  await call('answer_agent', { task: 'T1', request_id: requestId, text: 'Proceed.' });
  assert.equal(second.prompts[0], 'From the lead:\n\nProceed.');
  assert.equal(record().tasks[0].workers[0].pendingQuestion, undefined);
});

test('user Stop cancels explicit decisions and grants even without closing the worker', async (t) => {
  const { h, appSessionId, requestGate, openGate, record, runtime, id, worker } =
    await gateWorker(t);
  await requestGate('Approve');
  await openGate('npm publish');
  const gateId = record().waiting[0].id;
  const messages = worker.prompts.length;
  await h.handle({ type: 'session.interrupt', appSessionId });
  assert.deepEqual(record().waiting, []);
  assert.equal(record().tasks[0].workers[0].commandGrants, undefined);
  await assert.rejects(runtime.answerGate(id, gateId, 'Approve'), /already answered/);
  assert.equal(worker.prompts.length, messages);
});

test('Stop while request_gate reads the plan prevents a late gate without blocking a new one', async (t) => {
  const { h, appSessionId, projects, id, openGate, record } = await gateWorker(t);
  const reading = deferred();
  const resume = deferred();
  const readPlan = projects.readPlan.bind(projects);
  t.mock.method(projects, 'readPlan', async () => {
    reading.resolve();
    await resume.promise;
    return readPlan(id);
  });
  const pending = openGate('npm publish', /stopped/);
  await reading.promise;
  await h.handle({ type: 'session.interrupt', appSessionId });
  resume.resolve();
  await pending;
  assert.deepEqual(record().waiting, []);
  const reopened = await ProjectService.open(join(h.home, 'projects'), () => undefined);
  assert.deepEqual(reopened.leadRecord(id).waiting, []);
  await openGate();
  assert.equal(record().waiting[0]?.kind, 'gate');
});

test('approving, spending or denying another command preserves an unspent grant', async (t) => {
  const { requestGate, ask, record } = await gateWorker(t);
  await requestGate('Approve');
  await requestGate('Approve', 'npm publish');
  assert.equal(await ask('publish', 'npm publish'), 'proceed_once');
  await requestGate('Approve', 'git push origin main');
  await requestGate('Deny', 'git push origin main');
  assert.deepEqual(
    record().tasks[0].workers[0].commandGrants?.map(({ command }) => command),
    ['vercel --prod'],
  );
  assert.equal(await ask('deploy', 'vercel --prod'), 'proceed_once');
  assert.equal(record().tasks[0].workers[0].commandGrants, undefined);
});

test('Stop during delivery withdraws the turn and a later failure cannot reopen the gate', async (t) => {
  const { h, id, runtime, appSessionId, openGate, record, answer } = await gateWorker(t);
  await openGate();
  // A decision that may have landed is never offered again.
  const unknown = t.mock.method(h.manager.chatLaunches, 'deliver', async () => ({
    status: 'unknown',
  }));
  const gateId = record().waiting[0].id;
  await answer('Approve');
  assert.deepEqual(record().waiting, []);
  await assert.rejects(runtime.answerGate(id, gateId, 'Approve'), /already answered/);
  unknown.mock.restore();
  await openGate('npm publish');
  const sending = deferred();
  const stopped = deferred();
  t.mock.method(
    h.manager.chatLaunches,
    'deliver',
    async (_id: string, _text: string, current: () => boolean) => {
      sending.resolve();
      await stopped.promise;
      assert.equal(current(), false);
      return { status: 'cancelled' };
    },
  );
  const pending = answer('Approve');
  await sending.promise;
  await h.handle({ type: 'session.interrupt', appSessionId });
  stopped.resolve();
  await assert.rejects(pending, /could not take the message/);
  assert.deepEqual(record().waiting, []);
  assert.equal(record().tasks[0].workers[0].commandGrants, undefined);
});

test('a stale Codex worker pauses at startup and start_agent reuses its checkout with a new session', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime(async (cwd) => {
    await initWorktreeRepo(cwd);
    const workspace = await createThreadWorkspace({ cwd, title: 'T1', branch: 'project-test-T1' });
    return [
      {
        id: 'T1',
        state: 'working',
        workers: [
          {
            id: 'W1',
            label: 'builder',
            harness: 'codex',
            state: 'working',
            appSessionId: 'old',
            assignmentId: 'first',
            worktree: workspace.cwd,
            branch: workspace.branch,
          },
        ],
      },
    ];
  });
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const [workspace] = projects.leadRecord(id).tasks[0].workers;
  assert.ok(workspace.worktree);
  const old = {
    ...historicalSummary('old', 'thread-1'),
    cwd: workspace.worktree,
    provider: 'codex' as const,
    projectTools: 'worker-1' as const,
  };
  const transcript = new ProviderTranscriptFile(old.appSessionId, () => old);
  await transcript.appendPrompt('First attempt');
  await transcript.flush();
  h.fixture.seedHistorySummaries([old]);
  const handoff = 'tasks/T1/workers/W1/HANDOFF.md';
  await new ProjectFolder(join(h.home, 'projects')).restore(id, handoff, 'First attempt');
  historyLoaded.resolve();
  await runtime.start();
  assert.equal(h.manager.sessionSummary('old')?.projectTools, 'worker-1');
  assert.equal(projects.leadRecord(id).tasks[0].state, 'paused');
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls));
  await runtime.deliver(id, 'Ship it', () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const call = toolCaller(lead);
  await call('update_plan', plan);
  const chats = h.manager.chatLaunches;
  const worker = new FakeFactorySession('worker-codex', {}, h.calls);
  t.mock.method(h.manager['codexProvider'], 'create', async () =>
    fakeProviderSession(worker.sessionId, worker),
  );
  t.mock.method(chats, 'catalog', async () => [
    { provider: 'codex', readiness: 'ready', defaultModelId: 'test-model', models: [] },
  ]);
  const result = JSON.parse(await call('start_agent', { ...start, worker: 'W1' }));
  assert.equal(result.app_session_id, 'worker-codex');
  assert.equal(h.manager.sessionSummary('worker-codex')?.projectTools, 'worker-5');
  assert.equal(h.manager.sessionSummary('worker-codex')?.provider, 'codex');
  assert.equal(result.worktree, workspace.worktree);
  assert.equal(result.branch, workspace.branch);
  assert.equal(projects.leadRecord(id).tasks[0].state, 'working');
  assert.equal((await projects.readFile(id, handoff)).content, 'First attempt');
});

test('a native gate recovers from a transient save failure', async (t) => {
  const { ask, record, answer } = await gateWorker(t);
  t.mock.method(ProjectStore.prototype, 'save', () => Promise.reject(new Error('disk full')), {
    times: 1,
  });
  const pending = ask('retry', 'npm publish');
  await t.waitFor(() => assert.equal(record().waiting[0]?.kind, 'gate'));
  await answer('Deny');
  assert.equal(await pending, 'refuse');
});

test('a persistent save failure cancels the native approval and reports the error', async (t) => {
  const { ask, h, appSessionId, problems, record } = await gateWorker(t);
  t.mock.method(ProjectStore.prototype, 'save', () => Promise.reject(new Error('disk full')));
  const pending = ask('cancel', 'npm publish');
  await t.waitFor(() => assert.equal(h.manager.pendingApproval(appSessionId), undefined));
  assert.equal(await pending, 'cancel');
  assert.match(problems.join('\n'), /disk full/);
  assert.deepEqual(record().waiting, []);
});

test('an unused grant survives unrelated settlement and restart, but not consumption', async (t) => {
  const { h, runtime, id, requestGate, ask, answer, flush, worktree } = await gateWorker(t);
  await requestGate('Approve');
  const unrelated = ask('unrelated', 'gh pr merge');
  await flush();
  await answer('Deny');
  assert.equal(await unrelated, 'refuse');
  await flush();
  runtime.close();
  const reopen = () => ProjectService.open(join(h.home, 'projects'), () => undefined);
  const projects = await reopen();
  const [task] = projects.leadRecord(id).tasks[0].workers;
  assert.equal(task.commandGrants?.[0].worktree, worktree);
  assert.equal(task.commandGrants?.[0].assignmentId, task.assignmentId);
  const restarted = new ProjectRuntime(
    projects,
    h.manager,
    runtime['pullRequests'],
    (_, message) => assert.fail(message),
    runtime['portRanges'],
  );
  t.after(() => restarted.close());
  await restarted.start();
  assert.equal(await ask('match', 'vercel --prod'), 'proceed_once');
  assert.equal((await reopen()).leadRecord(id).tasks[0].workers[0].commandGrants, undefined);
});

test('a grant authorizes nothing until saved as spent and only one concurrent request', async (t) => {
  const { requestGate, ask, answer, record } = await gateWorker(t);
  await requestGate('Approve');
  t.mock.method(ProjectStore.prototype, 'save', () => Promise.reject(new Error('disk full')), {
    times: 1,
  });
  assert.equal(await ask('failed', 'vercel --prod'), 'cancel');
  assert.ok(record().tasks[0].workers[0].commandGrants?.length);
  const first = ask('first', 'vercel --prod');
  const second = ask('second', 'vercel --prod');
  assert.equal(await first, 'proceed_once');
  await t.waitFor(() => assert.equal(record().waiting[0]?.kind, 'gate'));
  await answer('Deny');
  assert.equal(await second, 'refuse');
  assert.equal(record().tasks[0].workers[0].commandGrants, undefined);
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
  await requestGate('Deny');
  await check('revoked');
  await requestGate('Approve');
  await check('different', 'vercel --prod --force');
  await requestGate('Approve');
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 30 * 60_000 + 1);
  await check('expired');
  assert.equal(record().tasks[0].workers[0].commandGrants, undefined);
  clock.mock.restore();
  await requestGate('Approve');
  await projects.archive(id, true);
  await projects.archive(id, false);
  await check('archived');
});

test('a started worker missing from history after a restart keeps its start for the user to check', async (t) => {
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime([
    {
      id: 'T1',
      state: 'working',
      workers: [
        {
          id: 'W1',
          label: 'builder',
          harness: 'droid',
          state: 'working',
          appSessionId: 'worker-T1',
          assignmentId: 'assignment-1',
          ports: '54170-54179',
          pendingStart: { briefVersion: 'v1' },
        },
      ],
    },
  ]);
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  await new ProjectFolder(join(h.home, 'projects')).restore(
    id,
    'tasks/T1/BRIEF.md',
    '# T1: Edited\nports: 4200-4209\n',
  );
  historyLoaded.resolve();
  await runtime.start();
  const worker = await runtime.serve({ id: 'worker-T1', isCurrent: () => true });
  const use = await worker?.retainWorkerPorts?.();
  assert.ok(use);
  assert.deepEqual(use.extraEnv, {
    DROIDEX_PORT_RANGE: '54170-54179',
    DROIDEX_PORT_START: '54170',
    DROIDEX_PORT_END: '54179',
  });
  use.release();
  const record = projects.find(id);
  assert.equal(record?.tasks[0]?.workers[0].appSessionId, 'worker-T1');
  assert.ok(record?.tasks[0]?.workers[0].pendingStart);
  assert.deepEqual(
    record.waiting.map(({ kind, taskId }) => ({ kind, taskId })),
    [{ kind: 'failure', taskId: 'T1' }],
  );
});
