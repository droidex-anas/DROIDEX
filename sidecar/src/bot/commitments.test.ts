import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BotService } from './BotService.js';
import { homeToolHandlers } from './botTools.js';
import { BotChildLauncher } from './childLaunch.js';
import { noPrs } from './childLaunchTestSupport.js';
import { READER_CHAT, setupWatchHarness, WRITER_CHAT, WRITER_TWO } from './watchesTestSupport.js';

function commitment(service: BotService) {
  const found = service.readRecord().commitments.find(({ commitmentId }) => commitmentId === 'c_1');
  assert.ok(found);
  return found;
}

const deploy = {
  id: 'd_deploy',
  commitmentId: 'c_1',
  bindingEpoch: 1,
  subject: {
    kind: 'gate-request' as const,
    chat: WRITER_CHAT,
    toolCallId: 'd_deploy',
    action: 'deploy',
    reason: 'It is green',
    command: 'npm run deploy',
  },
};

test('pausing a commitment spends its approvals and holds its work until the user resumes it', async (t) => {
  const { service, runtime, reserveChild, host } = await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const interrupt = t.mock.method(host.host, 'interrupt');
  await service.openDecision(deploy);
  const settled = await service.beginDecisionSettlement(
    deploy.id,
    0,
    { by: 'user', eventId: 'e1' },
    { kind: 'approve' },
  );
  await service.finishDecisionSettlement(deploy.id, settled.decision.revision, 'e1', 'gone');

  const { revision } = commitment(service);
  await runtime.pauseCommitment('c_1', revision);
  assert.equal(commitment(service).status, 'paused');
  assert.deepEqual(
    interrupt.mock.calls.map(({ arguments: [chat] }) => chat),
    [WRITER_CHAT],
  );
  await assert.rejects(runtime.pauseCommitment('c_1', revision), {
    code: 'stale',
    current: { revision: commitment(service).revision },
  });

  await runtime.resumeCommitment('c_1', commitment(service).revision);
  assert.equal(commitment(service).status, 'running');
  assert.equal(await service.spendGrant(WRITER_CHAT, 'npm run deploy'), false);
  assert.deepEqual(
    runtime
      .commitment('c_1')
      .detail.timeline.filter(({ kind }) => kind === 'status')
      .map(({ text }) => text)
      .slice(-3),
    ['Paused.', 'Its turn was cut short.', 'Work is under way.'],
  );
});

test('a pause voids an approval still being applied, and none is taken until the user resumes', async (t) => {
  const { service, runtime, reserveChild } = await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const { request_gate: requestGate } = runtime.serve(WRITER_CHAT, 'writer').handlers;
  assert.ok(requestGate);
  const ask = async (command: string) => {
    const gate = { action: 'deploy', command, reason: 'It is ready.' };
    const { decisionId } = (await requestGate(gate)) as { decisionId: string };
    const decision = service.readRecord().decisions.find(({ id }) => id === decisionId);
    assert.ok(decision);
    return decision;
  };
  const approve = ({ id, revision }: { id: string; revision: number }) =>
    service.beginDecisionSettlement(id, revision, { by: 'user', eventId: id }, { kind: 'approve' });

  const pauses = {
    commitment: async () => {
      await runtime.pauseCommitment('c_1', commitment(service).revision);
      return () => runtime.resumeCommitment('c_1', commitment(service).revision);
    },
    bot: async () => {
      await runtime.setPaused(true);
      return () => runtime.setPaused(false);
    },
  };
  for (const [paused, pause] of Object.entries(pauses)) {
    const command = `npm run deploy:${paused}`;
    const first = await ask(command);
    const { decision } = await approve(first);
    const resume = await pause();
    await resume();
    const settled = await service.finishDecisionSettlement(
      first.id,
      decision.revision,
      first.id,
      'gone',
    );
    assert.equal(settled.result, 'refused');
    assert.equal(await service.spendGrant(WRITER_CHAT, command), false);

    // The child can ask for the same step again, and the user answers it once work resumes.
    const again = await ask(command);
    assert.notEqual(again.id, first.id);
    assert.equal(again.state, 'open');
    const resumeAgain = await pause();
    await assert.rejects(approve(again), { code: 'refused' });
    await resumeAgain();
    const retried = await approve(again);
    await service.finishDecisionSettlement(again.id, retried.decision.revision, again.id, 'gone');
    assert.equal(await service.spendGrant(WRITER_CHAT, command), true);
  }
});

test('cancelling a commitment ends its children and decisions in one commit, then closes the chats', async (t) => {
  const { service, runtime, reserveChild, host } = await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  await service.openDecision(deploy);
  const { revision } = commitment(service);
  const { seq } = service.snapshot();

  assert.equal(await runtime.cancelCommitment('c_1', revision), seq + 1);
  const { detail } = runtime.commitment('c_1');
  assert.equal(detail.status, 'cancelled');
  assert.equal(detail.blocker, undefined);
  assert.deepEqual(detail.actions, []);
  assert.deepEqual(detail.decisions, []);
  assert.equal(detail.children[0]?.state, 'stopped');
  assert.equal(host.live.has(WRITER_CHAT), false);
  await assert.rejects(runtime.resumeCommitment('c_1', commitment(service).revision), {
    code: 'refused',
  });
});

test('Home drops a commitment only in a turn that answers the user, and is not told of it again', async (t) => {
  const { service, runtime, reserveChild, host } = await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  let messageIds: string[] = [];
  const { item_cancel } = homeToolHandlers({
    service,
    cancelItem: (...item) => runtime.cancelCommitment(...item),
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'turn', messageIds, memoryRevision: 0 }),
  });
  const cancel = () => item_cancel?.({ id: 'c_1', revision: commitment(service).revision });
  await assert.rejects(async () => cancel(), /answers no message of theirs/);
  assert.equal(host.live.has(WRITER_CHAT), true);

  messageIds = ['user-2'];
  const { inbox } = service.readRecord();
  await cancel();
  assert.equal(commitment(service).status, 'cancelled');
  assert.equal(host.live.has(WRITER_CHAT), false);
  assert.deepEqual(service.readRecord().inbox, inbox);
});

test('a user stop needs the current epoch, ends only that child, and tells Home to leave it stopped', async (t) => {
  const { runtime, reserveChild, host, waitFor } = await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  await reserveChild(READER_CHAT, 'review', 'bot/ship');
  await assert.rejects(runtime.stopChat(WRITER_CHAT, 0), { code: 'stale', current: { epoch: 1 } });

  await runtime.stopChat(WRITER_CHAT, 1);
  assert.equal(host.live.has(WRITER_CHAT), false);
  assert.deepEqual(
    runtime.commitment('c_1').detail.children.map(({ state }) => state),
    ['stopped', 'running'],
  );
  const told = () =>
    host.delivered.some(({ prompt }) => prompt.includes('Do not start a replacement'));
  await waitFor(told);
});

test('only the user’s own answer lets another child take the role of one they stopped', async (t) => {
  const { service, runtime, reserveChild, host, repo, waitFor } = await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  // One message waits for Home when the stop lands, and one is written after it.
  await service.queueHomeMessage('Also check the docs.');
  await runtime.stopChat(WRITER_CHAT, 1);
  await reserveChild(READER_CHAT, 'review', 'bot/ship');
  const status = await runtime.send('How is it going? Leave the writer stopped.');
  await waitFor(() => service.readRecord().lastUserMessageId === status);
  const prompts = host.delivered.map(({ prompt }) => prompt);
  const heard = prompts.findIndex((prompt) => prompt.includes('Do not start a replacement'));
  assert.ok(heard >= 0 && heard <= prompts.findIndex((prompt) => prompt.includes('Leave the')));

  let sourceMessageId = status;
  const { chat_start: chatStart } = homeToolHandlers({
    service,
    children: new BotChildLauncher(service, host.host, () => undefined, noPrs),
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'turn', sourceMessageId, memoryRevision: 0 }),
  });
  assert.ok(chatStart);
  const start = async () => {
    const input = { commitmentId: 'c_1', workspace: repo, kind: 'implement', depth: 'standard' };
    const reply = await chatStart({ ...input, brief: 'Go on.', doneWhen: 'Done.', route: 'auto' });
    const { decisionId } = reply as { decisionId?: string };
    assert.ok(decisionId);
    return decisionId;
  };
  const answer = (id: string, option: string) =>
    service.beginDecisionSettlement(id, 0, { by: 'user', eventId: id }, { kind: 'option', option });
  const replace = () => reserveChild(WRITER_TWO, 'implement', 'bot/ship');

  const kept = await start();
  await assert.rejects(replace(), /has not allowed a replacement/);
  await answer(kept, 'Keep it stopped');
  assert.equal(await start(), kept);
  await assert.rejects(replace(), /has not allowed a replacement/);

  // A later message lets Home ask again, and still allows nothing by itself.
  sourceMessageId = 'm_later';
  const allowed = await start();
  assert.notEqual(allowed, kept);
  await assert.rejects(replace(), /has not allowed a replacement/);

  // Until the user answers, further messages lead to that same question, so one answer unblocks the work.
  sourceMessageId = 'm_latest';
  assert.deepEqual(await Promise.all([start(), start()]), [allowed, allowed]);
  assert.equal(commitment(service).status, 'needs-user');
  await answer(allowed, 'Allow a replacement');
  assert.equal(commitment(service).blocker, undefined);
  assert.notEqual(commitment(service).status, 'needs-user');
  await replace();

  // That answer was about the first stop only.
  await runtime.stopChat(WRITER_TWO, 1);
  assert.notEqual(await start(), allowed);
});

test('voiding one gate leaves another request for the same command as it was', async (t) => {
  const { service, runtime, reserveChild } = await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const { request_gate: requestGate } = runtime.serve(WRITER_CHAT, 'writer').handlers;
  assert.ok(requestGate);
  const ask = async (reason: string) => {
    const reply = await requestGate({ action: 'deploy', command: 'npm run deploy', reason });
    return (reply as { decisionId: string }).decisionId;
  };
  const staging = await ask('Staging is green.');
  const hotfix = await ask('The hotfix is ready.');
  const { decision } = await service.beginDecisionSettlement(
    staging,
    0,
    { by: 'user', eventId: 'e1' },
    { kind: 'approve' },
  );
  await runtime.pauseCommitment('c_1', commitment(service).revision);
  await runtime.resumeCommitment('c_1', commitment(service).revision);
  await service.finishDecisionSettlement(staging, decision.revision, 'e1', 'gone');

  assert.equal(await ask('The hotfix is ready.'), hotfix);
  assert.deepEqual(
    service.snapshot().decisions.map(({ id }) => id),
    [hotfix],
  );
  assert.notEqual(await ask('Staging is green.'), staging);
});

test('Home is told its open work and what moves it, and again only once that changed', async (t) => {
  const { runtime, reserveChild, host, waitFor, service } = await setupWatchHarness(t);
  const prompts: string[] = [];
  const { create, deliver } = host.host;
  host.host.create = (command, id, launch) => {
    prompts.push(launch.firstTurn?.prompt() ?? '');
    return create(command, id, launch);
  };
  host.host.deliver = (id, prompt, ...rest) => {
    prompts.push(prompt);
    return deliver(id, prompt, ...rest);
  };
  const next = async (text: string) => {
    const turn = prompts.length;
    await runtime.send(text);
    await waitFor(() => prompts.length > turn && !service.readRecord().home.busy);
    return prompts[turn];
  };
  assert.match(await next('Hello'), /c_1 "Ship PR" \(running\): nobody works on it now/);
  assert.doesNotMatch(await next('How is it going?'), /open work/);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  assert.match(await next('And now?'), new RegExp(`implement child ${WRITER_CHAT} on codex is`));
  host.live.delete(WRITER_CHAT);
  assert.match(await next('Still?'), /nobody works on it now/);
  await runtime.cancelCommitment('c_1', commitment(service).revision);
  assert.match(await next('Never mind it.'), /You have no open work now/);
});

test('steering reaches Home as the user’s own message, even while Bot is paused', async (t) => {
  const { service, runtime, host, waitFor } = await setupWatchHarness(t);
  await runtime.setPaused(true);
  await runtime.steerCommitment('c_1', commitment(service).revision, 'Target the release branch.');
  await waitFor(() => host.delivered.length > 0);
  assert.equal(host.delivered[0]?.prompt, 'About "Ship PR" (c_1): Target the release branch.');
  assert.equal(service.snapshot().paused, true);
});
