import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { parseSessionLineEvents } from '../sessionTranscriptParser.js';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import { answeredByOf } from './answeredBy.js';
import { botToolSet } from './botMcpServer.js';
import { BotRuntime, type BotHomeHost } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { BotStore } from './botStore.js';
import { homeToolHandlers } from './botTools.js';
import { awaitedDelivery, lastDelivery } from './childDeliveries.js';
import { messageChild } from './childMessages.js';
import { childToolHandlers } from './childTools.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';
import { chat, child, noMerge, seeded } from './decisionsTestSupport.js';

/** The settings side of a host whose child keeps the ones it started on. */
const unchanged = {
  isLive: () => true,
  summary: () => undefined,
  updateSettings: () => Promise.resolve(true),
  setAutonomy: () => Promise.resolve(true),
  loginStatus: () => Promise.resolve(undefined),
};

/** Takes a prompt as an idle runtime does: prepared first, then `run` is the turn it starts. */
function takes(run: () => Promise<void>): BotHomeHost['deliver'] {
  return async (_chat, _prompt, _isCurrent, _deliveryId, prepare) => {
    assert.equal(await prepare?.(), undefined);
    await run();
    return { status: 'accepted', settled: Promise.resolve() };
  };
}

const shell = (requestId: string, command: string, cwd = child.workspace.cwd) =>
  ({
    request: {
      appSessionId: chat,
      requestId,
      kind: 'exec',
      title: 'Run',
      detail: command,
      raw: { command, cwd },
      canAlwaysAllow: false,
    },
    confirmationType: 'exec',
  }) satisfies ProviderApprovalRequest;

/** The child's live requests, as SessionInteractions holds them for one run. */
function interactions() {
  const approvals = new Map<string, ProviderApprovalRequest>();
  const questions = new Set<string>();
  const responses: string[] = [];
  const answeredWith: string[] = [];
  let failing = false;
  const port: BotInteractionPort = {
    pendingApprovals: () => [...approvals.values()],
    respondToApproval: (_chat, requestId, outcome) => {
      responses.push(`${requestId}:${outcome}`);
      if (failing) return Promise.reject(new Error('The provider dropped the connection.'));
      return Promise.resolve(approvals.delete(requestId));
    },
    isQuestionPending: (_chat, requestId) => questions.has(requestId),
    answerQuestion: (_chat, requestId, _answers, deliveryId, isCurrent) => {
      responses.push(`${requestId}:answered`);
      answeredWith.push(deliveryId);
      return Promise.resolve(isCurrent() && questions.delete(requestId));
    },
    appQuestion: () => undefined,
    followUser: () => undefined,
  };
  const fail = () => {
    failing = true;
  };
  return { approvals, questions, responses, answeredWith, port, fail };
}

const merge = 'gh pr merge 7 --squash';

test("Home's gated step is the user's card, which lets it run once and ends with the turn that asked", async (t) => {
  const { service } = await seeded(t);
  const home = '22222222-2222-4222-8222-222222222222';
  const login = { provider: 'claude' as const };
  await service.startHomeSegment(
    { appSessionId: home, login, botTools: botToolSet('home'), startedAt: 1 },
    { login, modelId: 'opus' },
  );
  await service.placeHome('/bot-home/scout');
  let recorded = Promise.resolve();
  const h = createInteractionsHarness({
    requestOpened: (id, requestId) => {
      recorded = decisions.approvalRequested(id, requestId);
    },
    requestClosed: (id, requestId) => {
      recorded = decisions.requestClosed(id, requestId);
    },
  });
  h.addLiveSession(home).summary.botTools = botToolSet('home');
  const decisions = new BotDecisions(
    service,
    {
      ...interactions().port,
      pendingApprovals: (id) => h.interactions.pendingApprovals(id),
      respondToApproval: (...answer) => h.interactions.respondToApproval(...answer),
    },
    1,
    noMerge,
  );
  h.interactions.allowBotStep = (...asked) => decisions.allowStep(...asked);
  const { requestApproval } = h.interactions.interactionsFor({ id: home });
  const run = (id: string, command: string) =>
    requestApproval(shell(id, command, '/bot-home/scout'));

  assert.equal(await run('r1', 'npm install && npm test'), 'proceed_once');
  assert.deepEqual(service.snapshot().decisions, []);

  const publishing = run('r2', 'npm publish');
  await recorded;
  const [card] = service.snapshot().decisions;
  assert.deepEqual([card.gate, card.commitmentId], ['deploy', undefined]);
  await decisions.settle(card.id, card.revision, { kind: 'approve' }, 'e1');
  assert.equal(await publishing, 'proceed_once');

  const again = run('r3', 'npm publish');
  await recorded;
  assert.equal(service.snapshot().decisions.length, 1);
  h.interactions.cancelPending(home);
  assert.equal(await again, 'cancel');
  await recorded;
  assert.deepEqual(service.snapshot().decisions, []);
});

test('an approval whose request died with its run lets the exact command run once, and a Stop expires the next grant', async (t) => {
  const { directory, service } = await seeded(t);
  const live = interactions();
  live.approvals.set('r1', shell('r1', merge));
  await new BotDecisions(service, live.port, 1, noMerge).approvalRequested(chat, 'r1');
  const [asked] = service.snapshot().decisions;
  assert.equal(asked.subject.kind === 'native-permission' && asked.subject.target, merge);
  assert.equal(service.snapshot().activity[0].status, 'needs-user');
  assert.equal(service.snapshot().activity[0].blocker?.decisionId, asked.id);

  const restored = await BotService.open(directory, () => undefined);
  await restored.recoverDecisions(2);
  const [stale] = restored.snapshot().decisions;
  assert.equal(stale.state, 'stale');
  const next = interactions();
  const decisions = new BotDecisions(restored, next.port, 2, noMerge);
  const approved = await decisions.settle(stale.id, stale.revision, { kind: 'approve' }, 'e1');
  assert.equal(approved.result, 'grant-issued');
  assert.deepEqual(
    await decisions.settle(stale.id, stale.revision, { kind: 'approve' }, 'e1'),
    approved,
  );
  assert.deepEqual(next.responses, []);
  assert.equal(restored.snapshot().activity[0].status, 'running');
  assert.match(
    restored
      .readRecord()
      .inbox.map(({ text }) => text)
      .join('\n'),
    /may run `gh pr merge 7 --squash` once/,
  );

  assert.equal(decisions.consumeGrant(chat, shell('r2', `${merge} --admin`)), undefined);
  assert.equal(decisions.consumeGrant(chat, shell('r3', merge, '/elsewhere')), undefined);
  assert.equal(await decisions.consumeGrant(chat, shell('r4', merge)), true);
  assert.equal(decisions.consumeGrant(chat, shell('r5', merge)), undefined);
  assert.equal(restored.readRecord().decisions[0].result, 'grant-used');

  next.approvals.set('r6', shell('r6', 'docker push ship'));
  await decisions.approvalRequested(chat, 'r6');
  next.approvals.delete('r6');
  await decisions.requestClosed(chat, 'r6');
  const gone = restored.snapshot().decisions[0];
  assert.equal(
    (await decisions.settle(gone.id, gone.revision, { kind: 'approve' }, 'e2')).result,
    'grant-issued',
  );
  await restored.cancelChild(chat);
  const { grants, decisions: settled } = restored.readRecord();
  assert.deepEqual(
    grants.map(({ state }) => state),
    ['used', 'expired'],
  );
  assert.equal(settled[1].result, 'grant-expired');
  assert.equal(decisions.consumeGrant(chat, shell('r7', 'docker push ship')), undefined);
});

test('a choice that may have reached its callback is never granted again; one that surely did not becomes a grant', async (t) => {
  const { directory, service } = await seeded(t);
  const live = interactions();
  for (const [id, command] of [
    ['r1', merge],
    ['r2', 'npm publish'],
    ['r3', 'docker push ship'],
  ])
    live.approvals.set(id, shell(id, command));
  const decisions = new BotDecisions(service, live.port, 1, noMerge);
  for (const id of ['r1', 'r2', 'r3']) await decisions.approvalRequested(chat, id);
  live.approvals.delete('r2');
  await decisions.requestClosed(chat, 'r2');
  const [handedOver, unsent, failed] = service.snapshot().decisions;
  const approve = (id: string, revision: number) =>
    service.beginDecisionSettlement(id, revision, { by: 'user', eventId: id }, { kind: 'approve' });
  await approve(handedOver.id, handedOver.revision);
  await approve(unsent.id, unsent.revision);
  live.fail();
  assert.equal(
    (await decisions.settle(failed.id, failed.revision, { kind: 'approve' }, 'e3')).result,
    'callback-gone',
  );

  const restored = await BotService.open(directory, () => undefined);
  await restored.recoverDecisions(2);
  const after = restored.readRecord();
  assert.deepEqual(
    after.decisions.map(({ state, result }) => [state, result]),
    [
      ['approved', 'callback-gone'],
      ['approved', 'grant-issued'],
      ['approved', 'callback-gone'],
    ],
  );
  assert.deepEqual(
    after.grants.map(({ command }) => command),
    ['npm publish'],
  );
  const again = await BotService.open(directory, () => undefined);
  await again.recoverDecisions(3);
  assert.equal(again.readRecord().seq, after.seq);
});

test('a child that waits for CI is refused, and Home hears why it asks for anything else', async (t) => {
  const { service } = await seeded(t);
  const live = interactions();
  const decisions = new BotDecisions(service, live.port, 1, noMerge);
  const ask = async (requestId: string, command: string, title: string) => {
    const approval = shell(requestId, command);
    live.approvals.set(requestId, { ...approval, request: { ...approval.request, title } });
    await decisions.approvalRequested(chat, requestId);
  };
  await ask('r1', 'gh pr checks 42 --watch', 'Wait for CI');
  assert.deepEqual(live.responses, ['r1:refuse']);
  assert.deepEqual(service.snapshot().decisions, []);

  await ask('r2', 'git push --force origin HEAD:feature', 'Rewrite the branch');
  await ask('r3', 'curl https://example.com', 'Read the API docs');
  const [force, unsorted] = service.snapshot().decisions;
  assert.equal(force.gate, 'merge-to-main');
  assert.equal(unsorted.gate, undefined);
  assert.equal(
    unsorted.subject.kind === 'native-permission' && unsorted.subject.reason,
    'Read the API docs',
  );
  assert.match(service.readRecord().inbox[1].text, /curl[^,]*, because: Read the API docs/);
});

test("Bot leaves ordinary chats' requests alone and cancels a child's once the user revokes its workspace", async (t) => {
  const { service } = await seeded(t);
  const live = interactions();
  const ordinary = '33333333-3333-4333-8333-333333333333';
  live.approvals.set('o1', {
    ...shell('o1', merge),
    request: { ...shell('o1', merge).request, appSessionId: ordinary },
  });
  const decisions = new BotDecisions(service, live.port, 1, noMerge);
  const before = service.readRecord().seq;
  await decisions.approvalRequested(ordinary, 'o1');
  await decisions.requestClosed(ordinary, 'o1');
  assert.deepEqual(live.responses, []);
  assert.equal(service.readRecord().seq, before);

  const { revision, ...delegation } = service.snapshot().delegation;
  await service.updateDelegation(revision, { ...delegation, workspaces: [] });
  live.approvals.set('r1', shell('r1', merge));
  await decisions.approvalRequested(chat, 'r1');
  assert.deepEqual(live.responses, ['r1:cancel']);
  assert.deepEqual(service.snapshot().decisions, []);
});

test("Bot answers its child's question once, never a permission, and its answer row reads as Bot's", async (t) => {
  const { directory, service } = await seeded(t);
  const live = interactions();
  live.approvals.set('r1', shell('r1', merge));
  const decisions = new BotDecisions(service, live.port, 1, noMerge);
  await decisions.approvalRequested(chat, 'r1');
  const [permission] = service.snapshot().decisions;
  for (const id of ['r1', permission.id])
    assert.throws(() => decisions.isNativeQuestion(chat, id), /only the user/);
  assert.deepEqual(live.responses, []);
  assert.equal(service.snapshot().decisions[0].state, 'open');

  for (const requestId of ['q1', 'q2']) {
    live.questions.add(requestId);
    await decisions.questionAsked({
      appSessionId: chat,
      requestId,
      questions: [{ index: 0, question: 'Squash or merge?', options: [] }],
    });
  }
  live.questions.delete('q2');

  const delivered: { prompt: string; deliveryId: string }[] = [];
  const host = {
    ...unchanged,
    deliver: (_id: string, prompt: string, _current: () => boolean, deliveryId: string) => {
      delivered.push({ prompt, deliveryId });
      return Promise.resolve<AutomationDeliveryReceipt>({
        status: 'accepted',
        settled: Promise.resolve(),
      });
    },
    reconcile: () => Promise.resolve('unknown' as const),
    interrupt: () => Promise.resolve(),
  };
  const context = { service, host, decisions, requireCurrent: () => undefined };
  const answer = (questionId: string, turn = 'turn-1', text = 'Squash.') =>
    messageChild(context, turn, { chat, text, questionId });
  assert.equal((await answer('q1')).question, 'answered');
  assert.equal((await answer('q1')).state, 'delivered');
  await assert.rejects(answer('q1', 'turn-2', 'Merge.'), /already has an answer/);
  assert.deepEqual(live.responses, ['q1:answered']);
  assert.deepEqual(answeredByOf(live.answeredWith[0]), {
    answeredBy: { kind: 'bot', homeGeneration: 0 },
  });
  await assert.rejects(answer('q9'), /not a question/);
  const sent = await answer('q2');
  assert.deepEqual([sent.state, sent.question], ['delivered', 'stale']);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].prompt, /^<droidex>\nBot answers your question q2:\nSquash\./);
  const [row] = parseSessionLineEvents(
    chat,
    chat,
    'primary',
    {
      type: 'message',
      id: 'm1',
      timestamp: new Date(1).toISOString(),
      message: { role: 'user', content: [{ type: 'text', text: delivered[0].prompt }] },
      deliveryId: delivered[0].deliveryId,
    },
    { canvas: null },
  );
  assert.deepEqual(row.answeredBy, { kind: 'bot', homeGeneration: 0 });
  assert.deepEqual(answeredByOf('ordinary-delivery'), {});

  // After a restart the question's callback is gone, but who asked it is not.
  live.questions.add('q3');
  await decisions.questionAsked({
    appSessionId: chat,
    requestId: 'q3',
    questions: [{ index: 0, question: 'Tag it?', options: [] }],
  });
  const restored = await BotService.open(directory, () => undefined);
  const late = await messageChild(
    {
      ...context,
      service: restored,
      decisions: new BotDecisions(restored, interactions().port, 2, noMerge),
    },
    'turn-3',
    { chat, text: 'Yes.', questionId: 'q3' },
  );
  assert.deepEqual([late.state, late.question], ['delivered', 'stale']);
});

test('a message to a child is refused once the user revokes its workspace or pauses its work', async (t) => {
  const { service } = await seeded(t);
  const delivered: string[] = [];
  const host = {
    ...unchanged,
    deliver: (_id: string, prompt: string) => {
      delivered.push(prompt);
      return Promise.resolve<AutomationDeliveryReceipt>({
        status: 'accepted',
        settled: Promise.resolve(),
      });
    },
    reconcile: () => Promise.resolve('unknown' as const),
    interrupt: () => Promise.resolve(),
  };
  const send = (turn: string) =>
    messageChild({ service, host, requireCurrent: () => undefined }, turn, {
      chat,
      text: 'Rebase first.',
    });
  const commitment = service.readRecord().commitments[0];
  await service.saveCommitment(commitment.revision, { ...commitment, status: 'paused' });
  await assert.rejects(send('turn-1'), /Resume the commitment/);
  await service.saveCommitment(commitment.revision + 1, commitment);
  const { revision, ...delegation } = service.snapshot().delegation;
  await service.updateDelegation(revision, { ...delegation, workspaces: [] });
  await assert.rejects(send('turn-2'), /no longer has an active assignment/);
  assert.deepEqual(delivered, []);
});

test("a policy edit withdraws a child's live request and cancels it, so the child is not left blocked", async (t) => {
  const { service } = await seeded(t);
  const live = interactions();
  live.approvals.set('r1', shell('r1', merge));
  const decisions = new BotDecisions(service, live.port, 1, noMerge);
  await decisions.approvalRequested(chat, 'r1');
  await service.updateRules(0, []);
  await decisions.releaseStale();
  assert.deepEqual(live.responses, ['r1:cancel']);
  assert.deepEqual(service.snapshot().decisions, []);
  assert.equal(service.readRecord().decisions[0].callbackGone, true);
  assert.equal(service.snapshot().activity[0].status, 'running');
  assert.match(service.readRecord().inbox.at(-1)?.text ?? '', /policy changed/);
  await decisions.releaseStale();
  assert.deepEqual(live.responses, ['r1:cancel']);
});

test('a pause that lands before an approval is handed over withdraws the live request instead', async (t) => {
  const { service } = await seeded(t);
  const live = interactions();
  live.approvals.set('r1', shell('r1', merge));
  const decisions = new BotDecisions(service, live.port, 1, noMerge);
  await decisions.approvalRequested(chat, 'r1');
  const [open] = service.snapshot().decisions;
  const begin = service.beginDecisionSettlement.bind(service);
  t.mock.method(service, 'beginDecisionSettlement', async (...args: Parameters<typeof begin>) => {
    const started = await begin(...args);
    await service.setPaused(true);
    await service.setPaused(false);
    return started;
  });
  const settled = await decisions.settle(open.id, open.revision, { kind: 'approve' }, 'e1');
  assert.deepEqual(live.responses, ['r1:cancel']);
  assert.equal(settled.result, 'refused');
  assert.equal(await service.spendGrant(chat, merge), false);
});

function childTools(service: BotService) {
  const handlers = childToolHandlers({
    service,
    child,
    requireCurrent: () => undefined,
    checkWorkspace: () => Promise.resolve(),
    requireDispatch: () => undefined,
    wake: () => undefined,
  });
  return (name: string, input: Record<string, unknown>) =>
    handlers[name](input) as Promise<Record<string, string>>;
}

test('a gate withdrawn by a policy edit can be asked again as a new decision', async (t) => {
  const { service } = await seeded(t);
  const call = childTools(service);
  const gate = { action: 'Merge PR 7', command: merge, reason: 'CI is green.' };
  const first = await call('request_gate', gate);
  assert.equal((await call('request_gate', gate)).decisionId, first.decisionId);
  await service.updateRules(0, []);
  assert.deepEqual(service.snapshot().decisions, []);

  const again = await call('request_gate', gate);
  assert.notEqual(again.decisionId, first.decisionId);
  assert.equal(again.state, 'open');
  assert.deepEqual(
    service.snapshot().decisions.map(({ id }) => id),
    [again.decisionId],
  );
});

test('the same report after a new message is a new report, and a repeated call is not', async (t) => {
  const { directory, service } = await seeded(t, (intents) => {
    intents.push({ actionId: 'launch-ship', fingerprint: 'f', state: 'delivered', child });
  });
  const report = { status: 'done', summary: 'The build passed.', next: 'Nothing.' };
  const first = await childTools(service)('report', report);
  assert.equal((await childTools(service)('report', report)).reportId, first.reportId);

  const record = service.readRecord();
  record.intents.push({
    actionId: 'chat_message:turn-2:abc',
    fingerprint: 'abc',
    state: 'delivered',
    destination: { chat, commitmentId: child.commitmentId, deliveryId: 'm2' },
  });
  await new BotStore(directory).save(record);
  const restored = await BotService.open(directory, () => undefined);
  assert.equal(
    awaitedDelivery(restored.readRecord().intents, chat)?.actionId,
    'chat_message:turn-2:abc',
  );

  const call = childTools(restored);
  const second = await call('report', report);
  assert.notEqual(second.reportId, first.reportId);
  assert.equal((await call('report', report)).reportId, second.reportId);
  assert.equal(awaitedDelivery(restored.readRecord().intents, chat), undefined);
});

test('a gate asked while a Rules save is queued opens once, under the policy that holds it', async (t) => {
  const { service } = await seeded(t);
  const call = childTools(service);
  const gate = { action: 'Merge PR 7', command: merge, reason: 'CI is green.' };
  const saving = service.updateRules(0, []);
  await assert.rejects(call('request_gate', gate), /policy changed/);
  await saving;

  const opened = await call('request_gate', gate);
  assert.equal((await call('request_gate', gate)).decisionId, opened.decisionId);
  assert.deepEqual(
    service.snapshot().decisions.map(({ id }) => id),
    [opened.decisionId],
  );
});

test('a report sent while its message is still being handed over answers that message', async (t) => {
  const { service } = await seeded(t);
  const report = { status: 'done', summary: 'The build passed.', next: 'Nothing.' };
  const call = childTools(service);
  const first = await call('report', report);

  let during: Record<string, string> | undefined;
  const host = {
    ...unchanged,
    // The child's turn starts, and reports, before the receipt is saved.
    deliver: takes(async () => {
      during = await call('report', report);
    }),
    reconcile: () => Promise.resolve('unknown' as const),
    interrupt: () => Promise.resolve(),
  };
  const context = { service, host, requireCurrent: () => undefined };
  await messageChild(context, 'turn-2', { chat, text: 'Run the build again.' });

  assert.ok(during);
  assert.notEqual(during.reportId, first.reportId);
  assert.equal((await call('report', report)).reportId, during.reportId);
  assert.equal(awaitedDelivery(service.readRecord().intents, chat), undefined);
});

test('a report the interrupted turn sends on its way out does not answer the message waiting to go', async (t) => {
  const { service } = await seeded(t);
  const report = { status: 'done', summary: 'The build passed.', next: 'Nothing.' };
  const call = childTools(service);

  let running = true;
  let old: Record<string, string> | undefined;
  let fresh: Record<string, string> | undefined;
  const host = {
    ...unchanged,
    deliver: (...delivery: Parameters<BotHomeHost['deliver']>) =>
      running
        ? Promise.resolve({ status: 'busy' as const, retryOn: 'target' as const })
        : takes(async () => {
            fresh = await call('report', report);
          })(...delivery),
    reconcile: () => Promise.resolve('unknown' as const),
    interrupt: async () => {
      old = await call('report', report);
      running = false;
    },
  };
  const context = { service, host, requireCurrent: () => undefined };
  await messageChild(context, 'turn-2', { chat, text: 'Rebase first.', now: true });

  assert.ok(old && fresh);
  assert.notEqual(fresh.reportId, old.reportId);
  assert.equal(awaitedDelivery(service.readRecord().intents, chat), undefined);
});

test('a new level holds from the next step of a child at work, and lets through what waits', async (t) => {
  const { service } = await seeded(t);
  const live = interactions();
  const decisions = new BotDecisions(service, live.port, 1, noMerge);
  const { request } = shell('r1', '');
  const raw = { toolName: 'Edit', input: { file_path: `${child.workspace.cwd}/a.ts` } };
  const step = { confirmationType: 'edit', request: { ...request, kind: 'edit' as const, raw } };
  const ask = (autonomy: 'off' | 'low') =>
    service.updateChildSettings(chat, (saved) => {
      saved.pending = { settings: saved.settings, autonomy };
    });
  assert.equal(decisions.allowStep(chat, step), true);
  await ask('off');
  assert.equal(decisions.allowStep(chat, step), false);

  live.approvals.set('r1', step);
  await decisions.approvalRequested(chat, 'r1');
  await decisions.allowWaiting(chat);
  assert.deepEqual(live.responses, []);
  await ask('low');
  await decisions.allowWaiting(chat);
  assert.deepEqual(live.responses, ['r1:proceed_once']);
  const record = service.readRecord();
  assert.equal(record.decisions[0]?.state, 'expired');
  assert.deepEqual(record.inbox, []);
});

test('an answer waits for the turn the child asked in to end', async (t) => {
  const { service } = await seeded(t);
  const { questionId } = await childTools(service)('ask', { question: 'Squash or merge?' });
  const prompts: string[] = [];
  const arrive = takes(() => Promise.resolve());
  const host = {
    ...unchanged,
    deliver: (...delivery: Parameters<BotHomeHost['deliver']>) => {
      prompts.push(delivery[1]);
      return prompts.length === 1
        ? Promise.resolve({ status: 'busy' as const, retryOn: 'target' as const })
        : arrive(...delivery);
    },
    reconcile: () => Promise.resolve('unknown' as const),
    interrupt: () => Promise.reject(new Error('Its turn is not cut short.')),
  };
  const context = { service, host, requireCurrent: () => undefined };
  const sent = await messageChild(context, 'turn-2', { chat, text: 'Squash.', questionId });
  assert.deepEqual([sent.state, sent.question], ['delivered', 'answered']);
});

test('a message sent now leaves a fix alone that began while its account was checked', async (t) => {
  const { service } = await seeded(t);
  service.admit = async () => {
    const fix = { actionId: 'pr_fix:fix-1', fingerprint: 'fix-1' };
    await service.reserveEffect(fix, { chat, commitmentId: child.commitmentId }, () => undefined);
    await service.recordEffect(fix, 'queued', 'delivered');
    return 'admitted';
  };
  let interrupts = 0;
  const host = {
    ...unchanged,
    deliver: () => Promise.resolve({ status: 'busy' as const, retryOn: 'target' as const }),
    reconcile: () => Promise.resolve('unknown' as const),
    interrupt: () => {
      interrupts += 1;
      return Promise.resolve();
    },
  };
  const context = { service, host, requireCurrent: () => undefined };
  const sent = await messageChild(context, 'turn-2', { chat, text: 'Rebase first.', now: true });

  assert.equal(sent.state, 'not-delivered');
  assert.equal(interrupts, 0);
});

test('a message the child got after a later fix is the one its next report answers', async (t) => {
  const { service } = await seeded(t);
  service.admit = async () => {
    const fix = { actionId: 'pr_fix:fix-1', fingerprint: 'fix-1' };
    await service.reserveEffect(fix, { chat, commitmentId: child.commitmentId }, () => undefined);
    await service.recordEffect(fix, 'queued', 'delivered');
    return 'admitted';
  };
  const host = {
    ...unchanged,
    deliver: takes(() => Promise.resolve()),
    reconcile: () => Promise.resolve('unknown' as const),
    interrupt: () => Promise.resolve(),
  };
  const context = { service, host, requireCurrent: () => undefined };
  await messageChild(context, 'turn-2', { chat, text: 'Rebase first.' });

  assert.match(lastDelivery(service, chat)?.actionId ?? '', /^chat_message:/);
});

test('a report the interrupted turn sends does not stand in for its replacement after a restart', async (t) => {
  const { service } = await seeded(t);
  const call = childTools(service);
  let running = true;
  const host = {
    ...unchanged,
    deliver: () =>
      Promise.resolve(
        running
          ? { status: 'busy' as const, retryOn: 'target' as const }
          : { status: 'accepted' as const, settled: Promise.resolve() },
      ),
    reconcile: () => Promise.resolve('unknown' as const),
    interrupt: async () => {
      await call('report', { status: 'done', summary: 'Stopped.', next: 'Nothing.' });
      running = false;
    },
  };
  const context = { service, host, requireCurrent: () => undefined };
  await messageChild(context, 'turn-2', { chat, text: 'Rebase first.', now: true });

  // The replacement turn never reported, so a restart still owes Home a notice for it.
  assert.match(
    awaitedDelivery(service.readRecord().intents, chat)?.actionId ?? '',
    /^chat_message:/,
  );
});

test('a report sent while a refused message is settled answers the earlier brief', async (t) => {
  const { service } = await seeded(t);
  const call = childTools(service);
  const recordEffect = service.recordEffect.bind(service);
  let during: Record<string, string> | undefined;
  service.recordEffect = async (...args: Parameters<BotService['recordEffect']>) => {
    if (args[2] === 'not-delivered')
      during = await call('report', { status: 'done', summary: 'Done.', next: 'Nothing.' });
    return recordEffect(...args);
  };
  const host = {
    ...unchanged,
    deliver: () => Promise.resolve({ status: 'busy' as const, retryOn: 'target' as const }),
    reconcile: () => Promise.resolve('unknown' as const),
    interrupt: () => Promise.resolve(),
  };
  const context = { service, host, requireCurrent: () => undefined };
  await messageChild(context, 'turn-2', { chat, text: 'Rebase first.' });

  assert.ok(during);
  const reported = service.readRecord().intents.find(({ result }) => result === during?.reportId);
  assert.deepEqual(reported?.destination, { answers: 'launch' });
  assert.equal(awaitedDelivery(service.readRecord().intents, chat), undefined);
});

test("ask_user's answer reaches Home as an update and releases the commitment", async (t) => {
  const { service } = await seeded(t);
  const tools = homeToolHandlers({
    service,
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'turn-1', memoryRevision: 0 }),
  });
  const ask = {
    items: [
      {
        commitmentId: child.commitmentId,
        question: 'Ship v2 today or wait for QA?',
        options: ['Today', 'Wait'],
        recommendation: 'Wait',
      },
    ],
  };
  const { decisionIds } = (await tools.ask_user(ask)) as { decisionIds: string[] };
  assert.deepEqual(
    ((await tools.ask_user(ask)) as { decisionIds: string[] }).decisionIds,
    decisionIds,
  );
  assert.equal(service.snapshot().activity[0].status, 'needs-user');
  const [open] = service.snapshot().decisions;
  const decisions = new BotDecisions(service, interactions().port, 1, noMerge);
  const answered = await decisions.settle(
    open.id,
    open.revision,
    { kind: 'option', option: 'Wait' },
    'e1',
  );
  assert.equal(answered.state, 'approved');
  assert.equal(service.snapshot().activity[0].status, 'running');
  const [update] = service.readRecord().inbox;
  assert.equal(update.source, 'decision');
  assert.match(update.text, /answered .* "Ship v2 today or wait for QA\?": Wait/);
});

test('boot recovery settles messages and children from the store, and Home hears each once', async (t) => {
  const stopped = '22222222-2222-4222-8222-222222222222';
  const reported = '44444444-4444-4444-8444-444444444444';
  const asker = '66666666-6666-4666-8666-666666666666';
  const { directory } = await seeded(t, (intents) => {
    intents.push(
      {
        actionId: 'launch-stopped',
        fingerprint: 'f',
        state: 'cancelled',
        child: { ...child, appSessionId: stopped, kind: 'review', epoch: 1 },
      },
      {
        actionId: 'chat_message:turn-1:abc',
        fingerprint: 'abc',
        state: 'queued',
        destination: { chat, commitmentId: child.commitmentId, deliveryId: 'm1' },
      },
      {
        actionId: 'launch-reported',
        fingerprint: 'f',
        state: 'delivered',
        child: { ...child, appSessionId: reported, kind: 'review', manifest: botToolSet('reader') },
      },
      {
        actionId: `child:${reported}:0:report:r`,
        fingerprint: 'r',
        state: 'delivered',
        destination: { answers: 'launch-reported' },
      },
      {
        actionId: 'chat_message:turn-1:def',
        fingerprint: 'def',
        state: 'queued',
        destination: {
          chat,
          commitmentId: child.commitmentId,
          deliveryId: 'm2',
          questionId: 'q1',
          native: true,
        },
      },
      {
        actionId: 'launch-asker',
        fingerprint: 'f',
        state: 'delivered',
        child: { ...child, appSessionId: asker, kind: 'review', manifest: botToolSet('reader') },
      },
      { actionId: `child:${asker}:0:ask:a`, fingerprint: 'a', state: 'delivered' },
    );
  });

  const closed: string[] = [];
  const host: BotHomeHost = {
    whenSessionsKnown: () => Promise.resolve(),
    loginStatus: () => Promise.resolve(undefined),
    updateSettings: () => Promise.resolve(true),
    setAutonomy: () => Promise.resolve(true),
    summary: () => undefined,
    catalog: () => Promise.resolve([]),
    canRunHome: () => Promise.resolve(false),
    homeFolder: () => Promise.resolve(directory),
    knownFolders: () => Promise.resolve([]),
    readAltLogin: () => Promise.resolve({ readiness: 'unauthenticated', models: [] }),
    reserve: () => () => undefined,
    exists: () => true,
    isResumable: () => true,
    isLive: (id) => id === stopped && !closed.includes(id),
    isWorking: () => false,
    readLatest: () => Promise.resolve({}),
    readPage: () => Promise.resolve({ rows: [] }),
    create: () => assert.fail('Recovery never creates a chat'),
    resume: () => Promise.resolve(),
    stop: (id) => {
      closed.push(id);
      return Promise.resolve();
    },
    interrupt: () => Promise.resolve(),
    deliver: () => assert.fail('Recovery never resends'),
    reconcile: () => Promise.resolve('not-delivered'),
  };
  const boot = async () => {
    const restored = await BotService.open(directory, () => undefined);
    const runtime = new BotRuntime(restored, host, undefined, interactions().port);
    t.after(() => runtime.stop());
    await runtime.start();
    return restored.readRecord();
  };

  const first = await boot();
  assert.deepEqual(
    first.intents
      .filter(({ actionId }) => actionId.startsWith('chat_message'))
      .map(({ state }) => state),
    ['not-delivered', 'unknown'],
  );
  assert.deepEqual(closed, [stopped]);
  assert.deepEqual(
    first.inbox.map(({ key }) => key),
    ['message:m1', 'message:m2', `stopped:${chat}`, `stopped:${asker}`],
  );
  assert.match(first.inbox[1].text, /may not have arrived/);
  const second = await boot();
  assert.equal(second.seq, first.seq);
  assert.deepEqual(closed, [stopped]);

  // Home heard the notices; a later boot does not raise them again.
  await new BotStore(directory).save({ ...second, inbox: [] });
  const third = await boot();
  assert.deepEqual(third.inbox, []);
});
