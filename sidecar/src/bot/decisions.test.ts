import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { parseSessionLineEvents } from '../sessionTranscriptParser.js';
import { answeredByOf } from './answeredBy.js';
import { BotRuntime, type BotHomeHost } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { BotStore, type BotChildLaunch, type BotIntent } from './botStore.js';
import { homeToolHandlers } from './botTools.js';
import { messageChild } from './childMessages.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';

const chat = '11111111-1111-4111-8111-111111111111';
const child: BotChildLaunch = {
  appSessionId: chat,
  commitmentId: 'c_ship',
  kind: 'implement',
  depth: 'standard',
  route: 'auto',
  brief: 'Merge the release PR once it is green.',
  doneWhen: 'PR 7 is merged.',
  settings: { login: { provider: 'codex' }, modelId: 'gpt-x' },
  manifest: 'writer-1',
  workspaceGrant: '/repo',
  policyRevision: 0,
  epoch: 0,
  workspace: { root: '/repo', cwd: '/repo/.bot/ship', branch: 'bot/ship', baseCommit: 'abc123' },
  title: 'Ship',
  prompt: 'Ship it',
};

/** A Bot with one commitment and one running writer child, as a launch leaves it. */
async function seeded(t: TestContext, extra: (intents: BotIntent[]) => void = () => undefined) {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-bot-decisions-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const service = await BotService.open(directory, () => undefined);
  await service.saveCommitment(undefined, {
    commitmentId: child.commitmentId,
    title: 'Ship the release',
    goal: 'Release v2',
    scope: 'Merge PR 7',
    status: 'running',
    preview: 'Working',
    criteria: [],
    outputs: [],
    sourceMessageId: 'user-1',
    criteriaFrozenAt: 0,
    createdAt: 1,
    changedAt: 1,
  });
  const record = service.readRecord();
  record.intents.push({ actionId: 'launch', fingerprint: 'f', state: 'delivered', child });
  extra(record.intents);
  await new BotStore(directory).save(record);
  return { directory, service: await BotService.open(directory, () => undefined) };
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
  const port: BotInteractionPort = {
    pendingApprovals: () => [...approvals.values()],
    respondToApproval: (_chat, requestId, outcome) => {
      responses.push(`${requestId}:${outcome}`);
      return Promise.resolve(approvals.delete(requestId));
    },
    isQuestionPending: (_chat, requestId) => questions.has(requestId),
    answerQuestion: (_chat, requestId) => questions.delete(requestId),
  };
  return { approvals, questions, responses, port };
}

const merge = 'gh pr merge 7 --squash';

test('an approval whose request died with its run lets the exact command run once, and a Stop expires the next grant', async (t) => {
  const { directory, service } = await seeded(t);
  const live = interactions();
  live.approvals.set('r1', shell('r1', merge));
  await new BotDecisions(service, live.port, 1).approvalRequested(chat, 'r1');
  const [asked] = service.snapshot().decisions;
  assert.equal(asked.subject.kind === 'native-permission' && asked.subject.target, merge);
  assert.equal(service.snapshot().activity[0].status, 'needs-user');
  assert.equal(service.snapshot().activity[0].blocker?.decisionId, asked.id);

  const restored = await BotService.open(directory, () => undefined);
  await restored.recoverDecisions(2);
  const [stale] = restored.snapshot().decisions;
  assert.equal(stale.state, 'stale');
  const next = interactions();
  const decisions = new BotDecisions(restored, next.port, 2);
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

  next.approvals.set('r6', shell('r6', 'git push origin bot/ship'));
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
  assert.equal(decisions.consumeGrant(chat, shell('r7', 'git push origin bot/ship')), undefined);
});

test('a crash between recording the choice and answering it settles from the choice at boot, once', async (t) => {
  const { directory, service } = await seeded(t);
  const live = interactions();
  live.approvals.set('r1', shell('r1', merge));
  live.approvals.set('r2', shell('r2', 'npm publish'));
  const decisions = new BotDecisions(service, live.port, 1);
  await decisions.approvalRequested(chat, 'r1');
  await decisions.approvalRequested(chat, 'r2');
  const [first, second] = service.snapshot().decisions;
  const choose = (id: string, revision: number, kind: 'approve' | 'deny') =>
    service.beginDecisionSettlement(id, revision, { by: 'user', eventId: kind }, { kind });
  await choose(first.id, first.revision, 'approve');
  await choose(second.id, second.revision, 'deny');

  const restored = await BotService.open(directory, () => undefined);
  await restored.recoverDecisions(2);
  const after = restored.readRecord();
  assert.deepEqual(
    after.decisions.map(({ state, result }) => [state, result]),
    [
      ['approved', 'grant-issued'],
      ['denied', 'callback-gone'],
    ],
  );
  assert.equal(after.grants.length, 1);
  const again = await BotService.open(directory, () => undefined);
  await again.recoverDecisions(3);
  assert.equal(again.readRecord().seq, after.seq);
});

test("Bot answers its child's question but never a permission, and its answer row reads as Bot's", async (t) => {
  const { service } = await seeded(t);
  const live = interactions();
  live.approvals.set('r1', shell('r1', merge));
  const decisions = new BotDecisions(service, live.port, 1);
  await decisions.approvalRequested(chat, 'r1');
  const [permission] = service.snapshot().decisions;
  for (const id of ['r1', permission.id])
    assert.throws(() => decisions.answerQuestion(chat, id, 'Yes, merge it.'), /only the user/);
  assert.deepEqual(live.responses, []);
  assert.equal(service.snapshot().decisions[0].state, 'open');

  live.questions.add('q1');
  decisions.questionAsked({
    appSessionId: chat,
    requestId: 'q1',
    questions: [{ index: 0, question: 'Squash or merge?', options: [] }],
  });
  assert.equal(decisions.answerQuestion(chat, 'q1', 'Squash.'), 'answered');
  assert.equal(decisions.answerQuestion(chat, 'q1', 'Squash.'), 'not-pending');

  const delivered: { prompt: string; deliveryId: string }[] = [];
  const host = {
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
  const sent = await messageChild(
    { service, host, decisions, requireCurrent: () => undefined },
    'turn-1',
    { chat, text: 'Squash.', questionId: 'q9' },
  );
  assert.deepEqual([sent.state, sent.question], ['delivered', 'stale']);
  assert.match(delivered[0].prompt, /^<droidex>\nBot answers your question q9:\nSquash\./);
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
});

test("ask_user's answer reaches Home as an update and releases the commitment", async (t) => {
  const { service } = await seeded(t);
  const tools = homeToolHandlers({
    service,
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'turn-1' }),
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
  const decisions = new BotDecisions(service, interactions().port, 1);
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

test('boot recovery settles decisions, messages and children, and a second boot changes nothing', async (t) => {
  const stopped = '22222222-2222-4222-8222-222222222222';
  const { directory, service } = await seeded(t, (intents) => {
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
    );
  });
  const live = interactions();
  live.approvals.set('r1', shell('r1', merge));
  await new BotDecisions(service, live.port, 1).approvalRequested(chat, 'r1');
  const [open] = service.snapshot().decisions;
  await service.beginDecisionSettlement(
    open.id,
    open.revision,
    { by: 'user', eventId: 'e' },
    {
      kind: 'approve',
    },
  );

  const closed: string[] = [];
  const host: BotHomeHost = {
    whenSessionsKnown: () => Promise.resolve(),
    catalog: () => Promise.resolve([]),
    canRunHome: () => Promise.resolve(false),
    homeFolder: () => Promise.resolve(directory),
    reserve: () => () => undefined,
    exists: () => true,
    isLive: (id) => id === stopped && !closed.includes(id),
    create: () => assert.fail('Recovery never creates a chat'),
    resume: () => Promise.resolve(),
    stop: (id) => {
      closed.push(id);
      return Promise.resolve();
    },
    interrupt: () => Promise.resolve(),
    endedMidTurn: (id) => Promise.resolve(id === chat),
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
    [first.decisions[0].state, first.decisions[0].result],
    ['approved', 'grant-issued'],
  );
  assert.equal(
    first.intents.find(({ actionId }) => actionId.startsWith('chat_message'))?.state,
    'not-delivered',
  );
  assert.deepEqual(closed, [stopped]);
  assert.deepEqual(
    first.inbox.map(({ key }) => key),
    [`decision:${open.id}`, 'message:m1', `restart:${chat}`],
  );
  const second = await boot();
  assert.equal(second.seq, first.seq);
  assert.deepEqual(closed, [stopped]);
});
