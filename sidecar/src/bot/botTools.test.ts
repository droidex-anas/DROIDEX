import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BotService } from './BotService.js';
import { homeToolHandlers, type HomeToolContext } from './botTools.js';
import { setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

const criterion = { text: 'Required checks pass at the fix head', evidence: 'ci' as const };
const save = { title: 'Fix the auth test', goal: 'Auth test passes', scope: 'auth only' };

test('item_save makes one commitment per turn and title, and criteria only grow once work starts', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-bot-tools-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const service = await BotService.open(directory, () => undefined);
  const home: { turn?: ReturnType<HomeToolContext['turn']> } = {};
  const tools = homeToolHandlers({
    service,
    requireCurrent: () => undefined,
    turn: () => home.turn,
  });
  const itemSave = tools.item_save;
  assert.ok(itemSave);

  await assert.rejects(itemSave({ ...save, criteria: [criterion] }), /after they ask/);

  home.turn = { deliveryId: 'delivery-1', sourceMessageId: 'message-1', memoryRevision: 0 };
  const first = await itemSave({ ...save, criteria: [criterion] });
  // The model repeating the call in the same turn gets the same commitment.
  assert.deepEqual(await itemSave({ ...save, criteria: [criterion] }), first);
  await assert.rejects(
    itemSave({ ...save, goal: 'Something else', criteria: [criterion] }),
    /different input/,
  );
  const [saved] = service.readRecord().commitments;
  assert.equal(saved?.sourceMessageId, 'message-1');
  assert.equal(service.readRecord().commitments.length, 1);

  // A child started: the criteria the user agreed to are fixed.
  assert.ok(saved);
  const { revision, ...rest } = saved;
  await service.saveCommitment(revision, { ...rest, criteriaFrozenAt: 1 });
  const added = { text: 'A review is saved to the Library', evidence: 'review' as const };
  const id = saved.commitmentId;
  const blocked = await itemSave({ ...save, id, expectedRevision: 1, criteria: [added] });
  const [decision] = service.readRecord().decisions;
  assert.ok(decision);
  assert.ok(decision.subject.kind === 'user-choice');
  const { question } = decision.subject;
  assert.match(question, /No longer checked: Required checks pass at the fix head/);
  assert.match(question, /Checked from now on: A review is saved to the Library/);
  assert.deepEqual(blocked, {
    id,
    revision: 2,
    status: 'needs-user',
    decisionId: decision.id,
    next: 'The original criteria remain in force until the user approves this exact change. Resubmit it with the current revision after approval.',
  });
  assert.deepEqual(service.readRecord().commitments[0]?.criteria, saved.criteria);
  await itemSave({ ...save, id, expectedRevision: 2, criteria: [criterion, added] });
  const criteria = service.readRecord().commitments[0]?.criteria;
  assert.equal(criteria?.[0]?.id, saved.criteria[0]?.id);
  assert.equal(criteria?.[1]?.addedAfterDispatch, true);
});

test('a new commitment comes from the message it answers when several came in one turn', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-bot-tools-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const service = await BotService.open(directory, () => undefined);
  await service.queueHomeMessage('In the shop: the grid is uneven.', 'grid');
  await service.queueHomeMessage('In the shop: review this branch.', 'review');
  const messageIds = ['grid', 'review'];
  const { item_save: itemSave } = homeToolHandlers({
    service,
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'turn', messageIds, sourceMessageId: 'review', memoryRevision: 0 }),
  });
  const sourceOf = async (title: string, asked?: string) => {
    await itemSave({ ...save, title, criteria: [criterion], ...(asked && { asked }) });
    return service.readRecord().commitments.find((item) => item.title === title)?.sourceMessageId;
  };
  assert.equal(await sourceOf('Even out the grid', 'the grid is uneven'), 'grid');
  // Words that both messages have name neither, so the newest stands.
  assert.equal(await sourceOf('Look at the shop', 'In the shop'), 'review');
  assert.equal(await sourceOf('Review the branch'), 'review');
});

test('what the user says changes a started commitment at once, and ends the card that asked for it', async (t) => {
  const { service, reserveChild } = await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  let messageIds: string[] = [];
  const { item_save: itemSave } = homeToolHandlers({
    service,
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'turn', messageIds, memoryRevision: 0 }),
  });
  const item = () => service.readRecord().commitments[0];
  const change = { id: 'c_1', ...save, criteria: [criterion] };
  const { revision } = item();
  await assert.rejects(itemSave(change), new RegExp(`expectedRevision ${String(revision)} `));
  await itemSave({ ...change, expectedRevision: revision });
  assert.equal(item().status, 'needs-user');

  messageIds = ['message-2'];
  await itemSave({ ...change, expectedRevision: item().revision });
  assert.deepEqual([item().goal, item().status], [save.goal, 'running']);
  assert.deepEqual(service.snapshot().decisions, []);
});
