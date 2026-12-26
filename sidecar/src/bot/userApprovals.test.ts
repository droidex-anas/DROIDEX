import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import type { SessionManager } from '../SessionManager.js';
import { sessionManagerInteractions } from './BotRuntime.js';
import { homeToolHandlers } from './botTools.js';
import { childToolHandlers } from './childTools.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';
import {
  chat,
  child,
  github,
  interactions,
  noMerge,
  seeded,
  shell,
} from './decisionsTestSupport.js';
import { UserApprovals } from './userApprovals.js';

const mine = 'chat-of-mine';
const cwd = '/Users/someone/app';

function step(requestId: string, command: string): ProviderApprovalRequest {
  return {
    confirmationType: 'exec',
    request: {
      appSessionId: mine,
      requestId,
      kind: 'exec',
      title: 'Run a command',
      detail: command,
      canAlwaysAllow: true,
      raw: { command, cwd },
    },
  };
}

function mcpCall(requestId: string, serverName: string, toolName: string): ProviderApprovalRequest {
  const { request } = step(requestId, '');
  return {
    confirmationType: 'mcp_tool',
    request: { ...request, kind: 'mcp', raw: {} },
    mcpTools: [{ serverName, toolName }],
  };
}

async function fixture(t: TestContext) {
  const { service } = await seeded(t, undefined, () => {
    userApprovals.committed();
  });
  const waiting = new Map<string, ProviderApprovalRequest>();
  const answers: string[] = [];
  const notes: string[] = [];
  const chat = { cwd, isPlanning: false };
  const port: BotInteractionPort = {
    pendingApprovals: () => [...waiting.values()],
    respondToApproval: (_chat, requestId, outcome) => {
      if (waiting.delete(requestId)) answers.push(`${requestId}:${outcome}`);
      return Promise.resolve(answers.at(-1) === `${requestId}:${outcome}`);
    },
    userChat: (id) => (id === mine ? chat : undefined),
    note: (_chat, text) => {
      notes.push(text);
    },
    isQuestionPending: () => false,
    answerQuestion: () => Promise.resolve(false),
    appQuestion: () => undefined,
    followUser: () => undefined,
  };
  const turn = { deliveryId: 'turn-1', memoryRevision: 0, messageIds: ['yes allow it'] };
  const userApprovals = new UserApprovals(service, port, github);
  const tools = homeToolHandlers({
    service,
    userApprovals,
    requireCurrent: () => undefined,
    turn: () => turn,
  });
  const ask = (...steps: ProviderApprovalRequest[]) => {
    for (const asked of steps) waiting.set(asked.request.requestId, asked);
  };
  return { service, userApprovals, tools, chat, turn, answers, notes, ask };
}

test('Bot answers the one request the user said yes to, and leaves a line in their chat', async (t) => {
  const f = await fixture(t);
  f.ask(step('r1', 'git status'), step('r2', 'rm -rf dist'), step('r3', 'gh pr merge 8 --squash'));
  f.ask(step('r6', 'gh pr merge 7 --squash'));
  const { waiting } = (await f.tools.session_approval({ sessionId: mine })) as {
    waiting: { requestId: string; detail: string; onlyUser: boolean }[];
  };
  assert.deepEqual(
    waiting.map(({ detail, onlyUser }) => [detail, onlyUser]),
    [
      ['git status', false],
      ['rm -rf dist', false],
      ['gh pr merge 8 --squash', true],
      ['gh pr merge 7 --squash', false],
    ],
  );
  const answer = (requestId: string, sessionId = mine) =>
    f.tools.session_approval({ sessionId, requestId, answer: 'allow' });
  await answer('r2');
  assert.deepEqual(f.answers, ['r2:proceed_once']);
  assert.equal(f.notes.length, 1);
  assert.deepEqual(await answer('r2'), {
    sessionId: mine,
    requestId: 'r2',
    result: 'no longer waiting',
  });
  await assert.rejects(answer('r3'), /Only the user can allow this one/);
  await assert.rejects(answer('r1', 'a-child'), /no open chat of the user's own/);

  f.ask(mcpCall('r4', 'droidex-automations', 'automation_run_now'));
  await assert.rejects(answer('r4'), /Only the user can allow this one/);

  // Nor does a command beside it hide the automation.
  const script = step('r5', '');
  script.request.raw = {
    toolUses: [
      { details: { type: 'exec', fullCommand: 'ls' }, toolUse: { name: 'Execute', input: {} } },
      {
        details: {
          type: 'mcp_tool',
          serverName: 'droidex-automations',
          toolName: 'automation_update',
        },
        toolUse: { input: {} },
      },
    ],
  };
  f.ask(script);
  await assert.rejects(answer('r5'), /Only the user can allow this one/);

  // A background turn has no yes of theirs.
  f.turn.messageIds = [];
  await assert.rejects(answer('r1'), /answers no message/);
  await assert.rejects(f.tools.session_handover({ sessionId: mine, handled: true }), /no message/);
  assert.deepEqual(f.answers, ['r2:proceed_once']);
});

test('a chat handed to Bot goes on with its ordinary steps until it is taken back', async (t) => {
  const f = await fixture(t);
  const ordinary = step('r1', 'npm test');
  const merge = step('r2', 'git push origin main');
  const allows = (asked: ProviderApprovalRequest) => f.userApprovals.allowStep(mine, asked);
  assert.equal(allows(ordinary), false);
  f.ask(ordinary, merge, step('r4', 'gh pr merge 7'), step('r5', 'gh pr merge 8'));
  const handover = (handled: boolean) => f.tools.session_handover({ sessionId: mine, handled });
  assert.deepEqual(await handover(true), { handled: [mine] });
  await f.userApprovals.allowWaiting(mine);
  assert.deepEqual(f.answers, ['r1:proceed_once', 'r4:proceed_once']);
  assert.deepEqual([allows(ordinary), allows(merge)], [true, false]);

  // Of a call to a server of the user's, only its name is known.
  assert.equal(allows(mcpCall('r3', 'github', 'push_files')), false);

  f.chat.isPlanning = true;
  assert.equal(allows(ordinary), false);
  f.chat.isPlanning = false;
  assert.deepEqual(await handover(false), { handled: [] });
  assert.equal(allows(ordinary), false);
});

test('a handover for a commitment is held while that is paused, and ends with it', async (t) => {
  const f = await fixture(t);
  const [{ commitmentId, revision }] = f.service.readRecord().commitments;
  const ordinary = step('r1', 'npm test');
  const handover = { sessionId: mine, handled: true, commitmentId };
  await f.tools.session_handover(handover);
  assert.equal(f.userApprovals.allowStep(mine, ordinary), true);

  await f.service.pauseCommitment(commitmentId, revision);
  assert.equal(f.userApprovals.allowStep(mine, ordinary), false);
  f.ask(ordinary);
  await f.service.resumeCommitment(commitmentId, revision + 1);
  assert.deepEqual(f.answers, ['r1:proceed_once']);

  await f.service.cancelCommitment(commitmentId, revision + 2);
  assert.equal(f.userApprovals.allowStep(mine, ordinary), false);
  assert.deepEqual(
    f.notes.map((note) => note.replace(/^\S+ /, '')),
    [
      'now allows ordinary steps here.',
      'no longer allows steps here.',
      'now allows ordinary steps here.',
      'no longer allows steps here.',
    ],
  );
});

test('a chat handed over for good stays so when a commitment Bot follows it for ends', async (t) => {
  const f = await fixture(t);
  const [{ commitmentId, revision }] = f.service.readRecord().commitments;
  await f.service.watchChat(mine, { reason: 'The release needs it.', commitmentId });
  await f.tools.session_handover({ sessionId: mine, handled: true });
  await f.service.cancelCommitment(commitmentId, revision);
  assert.equal(f.userApprovals.allowStep(mine, step('r1', 'npm test')), true);
  assert.equal(f.notes.length, 1);
});

test("only the user's own open chats are theirs to hand over, never Bot's or a Project's", () => {
  const summary = { cwd, interactionMode: 'auto' };
  const live: Record<string, object> = {
    [mine]: summary,
    child: summary,
    lead: { ...summary, projectTools: 'lead-1' },
    archived: summary,
  };
  const { userChat } = sessionManagerInteractions({
    registry: { getLive: (id: string) => id in live && { summary: live[id] } },
    isBotSession: (id: string) => id === 'child',
    isChatHidden: (id: string) => id === 'archived',
  } as unknown as SessionManager);
  assert.deepEqual(
    [mine, 'child', 'lead', 'archived', 'closed'].filter((id) => userChat(id)),
    [mine],
  );
});

test("a line Bot leaves in a chat is stored there and stays in sight when the turn's work folds", () => {
  const left: unknown[] = [];
  const { note } = sessionManagerInteractions({
    appendStoredStatus: (...row: unknown[]) => Promise.resolve(void left.push(row)),
  } as unknown as SessionManager);
  note(mine, 'Bot allowed this step for you.');
  assert.deepEqual(left, [[mine, 'Bot allowed this step for you.', { newSetting: true }]]);
});

test('a step that only the user can allow is put off by Home or by time, and its card stays for them, but Home never allows it or answers about an app', async (t) => {
  const { service } = await seeded(t);
  const live = interactions();
  const decisions = new BotDecisions(service, live.port, 1, noMerge);
  const { session_approval, chat_stop } = homeToolHandlers({
    service,
    children: {} as never,
    userApprovals: new UserApprovals(service, live.port),
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'turn-1', memoryRevision: 0 }),
  });
  const answer = (answer: 'allow' | 'deny') =>
    session_approval({ sessionId: chat, requestId: 'r1', answer });
  const step = shell('r1', 'git push origin HEAD:main');
  // It asked in words before it ran the step, which leaves one card.
  await service.openDecision({
    id: 'd_words',
    commitmentId: child.commitmentId,
    bindingEpoch: child.epoch,
    subject: {
      kind: 'gate-request',
      chat,
      toolCallId: 'd_words',
      action: 'Push to main',
      command: 'git push origin HEAD:main',
      reason: 'The user wants it there.',
    },
  });
  live.approvals.set('r1', step);
  await decisions.approvalRequested(chat, 'r1');
  assert.equal(service.snapshot().decisions.filter(({ state }) => state === 'open').length, 1);
  assert.equal(service.snapshot().activity[0].status, 'needs-user');
  await assert.rejects(answer('allow'), /Only the user can allow this one/);
  await answer('deny');
  await decisions.requestClosed(chat, 'r1');
  assert.deepEqual(live.responses, ['r1:refuse']);

  // The child is done without it, and the card still waits for the user.
  const { report } = childToolHandlers({
    service,
    child,
    requireCurrent: () => undefined,
    checkWorkspace: () => Promise.resolve(),
    requireDispatch: () => undefined,
    wake: () => undefined,
  });
  await report({ status: 'done', summary: 'All but the push.', next: 'The push.' });
  const [card] = service.snapshot().decisions;
  assert.equal(card.awaitsUser, true);
  await assert.rejects(chat_stop({ chat }), /only this child can run that step/);
  await decisions.settle(card.id, card.revision, { kind: 'approve' }, 'e1');
  assert.match(
    service.readRecord().inbox.at(-1)?.text ?? '',
    /may run `git push origin HEAD:main` once/,
  );
  assert.equal(await decisions.consumeGrant(chat, step), true);

  // One that nobody answers holds the child for two minutes, whatever Home does about it.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  live.approvals.set('r3', shell('r3', 'npm publish'));
  await decisions.approvalRequested(chat, 'r3');
  const { respondToApproval } = live.port;
  const refused = new Promise((resolve) => {
    live.port.respondToApproval = (...response) => {
      resolve(response[1]);
      return respondToApproval(...response);
    };
  });
  t.mock.timers.tick(2 * 60_000);
  assert.equal(await refused, 'r3');
  assert.equal(live.responses.at(-1), 'r3:refuse');
  assert.match(
    service.readRecord().inbox.at(-1)?.text ?? '',
    /put off\. That is no refusal.*finish the rest/,
  );
  assert.ok(service.snapshot().decisions.some(({ state }) => state === 'stale'));

  const app = { bundleId: 'com.apple.Safari', name: 'Safari', level: 'full' as const };
  live.approvals.set('r2', { ...step, request: { ...step.request, requestId: 'r2', app } });
  await decisions.approvalRequested(chat, 'r2');
  await assert.rejects(
    session_approval({ sessionId: chat, requestId: 'r2', answer: 'deny' }),
    /Only the user can allow this one/,
  );
});
