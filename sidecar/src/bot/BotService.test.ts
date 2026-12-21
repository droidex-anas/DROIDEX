import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { botSnapshotSchema } from '@droidex/protocol/wire';
import { z } from 'zod/v3';
import { BotService, checkAdmission } from './BotService.js';
import { BotStore, type BotCommitment } from './botStore.js';

async function history(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'droidex-bot-store-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

const commitment: Omit<BotCommitment, 'revision'> = {
  commitmentId: 'c_release_notes',
  title: 'Draft release notes',
  goal: 'Summarize the release',
  scope: 'Draft only',
  status: 'ready',
  preview: 'Ready to draft',
  criteria: [],
  outputs: [],
  sourceMessageId: 'home-message',
  createdAt: 100,
  changedAt: 100,
};

test('concurrent writes publish one batch each after persistence with consecutive sequences', async (t) => {
  const directory = await history(t);
  const store = new BotStore(directory);
  const observed: { published: number; persisted: number }[] = [];
  const documentSchema = z.object({ bot: botSnapshotSchema.pick({ seq: true }) });
  const bot = await BotService.open(directory, (batch) => {
    // Read synchronously at publication to distinguish this commit from a later one.
    const document = documentSchema.parse(JSON.parse(readFileSync(store.path, 'utf8')));
    observed.push({ published: batch.seq, persisted: document.bot.seq });
  });

  const writes = await Promise.allSettled([
    bot.updateProfile(0, { name: 'Scout', personality: 'Direct' }),
    bot.updateProfile(0, { name: 'Stale' }),
    bot.updateInstructions(0, 'Verify the outcome.'),
    bot.updateProfile(1, { name: null }),
  ]);
  assert.deepEqual(
    writes.map((write) => write.status),
    ['fulfilled', 'rejected', 'fulfilled', 'fulfilled'],
  );
  assert.deepEqual(
    observed,
    [1, 2, 3, 4].map((seq) => ({ published: seq, persisted: seq })),
  );

  const snapshot = botSnapshotSchema.parse(bot.snapshot());
  assert.equal(snapshot.profile.name, undefined);
  assert.equal(snapshot.profile.personality, 'Direct');
  assert.equal(snapshot.profile.revision, 2);
  assert.equal(snapshot.instructions.text, 'Verify the outcome.');
  assert.equal(snapshot.instructions.revision, 1);

  await assert.rejects(bot.updateInstructions(0, 'Stale draft'), {
    code: 'stale',
    current: { revision: 1, text: 'Verify the outcome.' },
  });
  const restored = await BotService.open(directory, (batch) => {
    observed.push({ published: batch.seq, persisted: batch.seq });
  });
  assert.equal(restored.snapshot().botId, snapshot.botId);
  assert.equal(restored.snapshot().seq, 4);
  assert.equal(observed.length, 4);
});

test('a failed rename publishes nothing, preserves the prior snapshot and leaves the queue usable', async (t) => {
  const directory = await history(t);
  const { path } = new BotStore(directory);
  const sequences: number[] = [];
  const bot = await BotService.open(directory, (batch) => sequences.push(batch.seq));
  const lastCommit = await readFile(path, 'utf8');
  // Make the destination a directory so the atomic rename fails after the temp write.
  const previous = join(dirname(path), 'previous');
  await rename(path, previous);
  await mkdir(path);

  await assert.rejects(bot.updateProfile(0, { name: 'Uncommitted' }), { code: 'EISDIR' });
  assert.deepEqual(await readdir(dirname(path)).then((names) => names.sort()), [
    'bot.json',
    'previous',
  ]);
  assert.equal(await readFile(previous, 'utf8'), lastCommit);
  assert.equal(bot.snapshot().profile.name, undefined);
  assert.deepEqual(sequences, [1]);

  await rm(path, { recursive: true });
  await rename(previous, path);
  await bot.updateProfile(0, { name: 'Committed' });
  assert.deepEqual(sequences, [1, 2]);
  assert.equal((await new BotStore(directory).load())?.profile.name, 'Committed');
});

test('reopening ignores interrupted temp writes and preserves unsupported or malformed documents', async (t) => {
  const directory = await history(t);
  const { path } = new BotStore(directory);
  const original = await BotService.open(directory, () => {});
  await writeFile(`${path}.interrupted.tmp`, '{"version":1,"bot":', 'utf8');
  const restored = await BotService.open(directory, () => {});
  assert.deepEqual(restored.snapshot(), original.snapshot());

  for (const [content, diagnostic] of [
    ['{"version":2,"bot":{}}', /Unsupported Bot store version 2/],
    ['{"version":1,"bot":{}}', /restore a valid copy/],
    ['{"version":1,"bot":', /restore a valid copy/],
  ] as const) {
    await writeFile(path, content, 'utf8');
    const batches: number[] = [];
    await assert.rejects(
      BotService.open(directory, (batch) => batches.push(batch.seq)),
      diagnostic,
    );
    assert.equal(await readFile(path, 'utf8'), content);
    assert.deepEqual(batches, []);
  }
});

test('delegation, standing rules and commitments reject stale revisions independently', async (t) => {
  const bot = await BotService.open(await history(t), () => {});
  const { revision, ...delegation } = bot.snapshot().delegation;
  await bot.updateDelegation(revision, { ...delegation, quotaShare: 75 });
  await bot.updateRules(0, []);
  await bot.saveCommitment(undefined, commitment);
  await bot.saveCommitment(0, { ...commitment, status: 'paused' });

  await assert.rejects(bot.updateDelegation(0, delegation), {
    code: 'stale',
    current: { revision: 1 },
  });
  await assert.rejects(bot.updateRules(0, []), { code: 'stale', current: { revision: 1 } });
  await assert.rejects(bot.saveCommitment(0, commitment), {
    code: 'stale',
    current: { revision: 1 },
  });
  const snapshot = bot.snapshot();
  assert.equal(snapshot.seq, 5);
  assert.equal(snapshot.delegation.quotaShare, 75);
  assert.equal(snapshot.activity[0]?.status, 'paused');
  assert.ok(
    snapshot.activity[0]?.actions.some((action) => action.command === 'bot.commitment.resume'),
  );
});

test('the effect ledger reserves once and replays the persisted receipt by exact input', async (t) => {
  const directory = await history(t);
  const bot = await BotService.open(directory, () => {});
  const key = { actionId: 'send:c_release_notes:home:3', fingerprint: 'original-input' };
  const reservations = await Promise.all([
    bot.reserveEffect(key, { deliveryId: 'first' }),
    bot.reserveEffect(key, { deliveryId: 'second' }),
  ]);
  assert.deepEqual(
    reservations.map(({ created }) => created),
    [true, false],
  );
  assert.deepEqual(reservations[1]?.intent.destination, { deliveryId: 'first' });
  await bot.recordEffect(key, 'queued', 'unknown');
  const receipt = await bot.recordEffect(key, 'unknown', 'delivered', { deliveryId: 'first' });

  const batches: number[] = [];
  const restored = await BotService.open(directory, (batch) => batches.push(batch.seq));
  assert.deepEqual(await restored.reserveEffect(key), { intent: receipt, created: false });
  await assert.rejects(restored.reserveEffect({ ...key, fingerprint: 'altered-input' }), {
    code: 'refused',
  });
  await assert.rejects(restored.recordEffect(key, 'queued', 'failed'), { code: 'stale' });
  assert.deepEqual(batches, []);
});

test('decisions persist intent before a callback and publish only their public view', async (t) => {
  const directory = await history(t);
  const decisions: unknown[] = [];
  const bot = await BotService.open(directory, (batch) => {
    for (const event of batch.events) {
      if (event.kind === 'decisionChanged') decisions.push(event.decision);
    }
  });
  await bot.saveCommitment(undefined, commitment);
  const open = await bot.openDecision({
    id: 'd_release',
    commitmentId: commitment.commitmentId,
    subject: {
      kind: 'native-permission',
      chat: 'child',
      requestId: 'native-request',
      runtime: 1,
      target: 'draft',
    },
    bindingEpoch: 3,
  });
  const [view] = botSnapshotSchema.parse(bot.snapshot()).decisions;
  assert.equal(view?.id, open.id);
  const authority = { by: 'user', eventId: 'home-decision' } as const;
  await assert.rejects(
    bot.beginDecisionSettlement(open.id, open.revision, authority, { kind: 'answer', text: 'Yes' }),
    { code: 'invalid' },
  );
  const { decision } = await bot.beginDecisionSettlement(open.id, open.revision, authority, {
    kind: 'approve',
  });
  assert.equal(decision.state, 'settling');
  const restored = await BotService.open(directory, () => {});
  assert.deepEqual(restored.readRecord().decisions[0], decision);
  assert.deepEqual(
    await restored.beginDecisionSettlement(open.id, open.revision, authority, { kind: 'approve' }),
    { decision, started: false },
  );
  await assert.rejects(
    restored.finishDecisionSettlement(
      open.id,
      decision.revision,
      'wrong-event',
      'callback-settled',
    ),
    { code: 'stale' },
  );
  const finished = await restored.finishDecisionSettlement(
    open.id,
    decision.revision,
    authority.eventId,
    'callback-gone',
  );
  assert.equal(finished.state, 'approved');
  assert.equal(finished.result, 'callback-gone');
  assert.equal(decisions.length, 2);
  for (const view of decisions) {
    const serialized = JSON.stringify(view);
    assert.doesNotMatch(serialized, /bindingEpoch|policyRevision|eventId/);
  }
});

test('concurrent admissions consume one sample per login across restart', async (t) => {
  const directory = await history(t);
  const bot = await BotService.open(directory, () => {});
  const login = { provider: 'codex' } as const;
  const observedAt = Date.now();
  const sample = {
    kind: 'metered',
    observedAt,
    expiresAt: observedAt + 60_000,
    windows: [{ usedPercent: 20 }],
  } as const;
  assert.deepEqual(await Promise.all([bot.admit(login, sample), bot.admit(login, sample)]), [
    'admitted',
    'stale',
  ]);

  const restored = await BotService.open(directory, () => {});
  assert.equal(await restored.admit(login, sample), 'stale');
  assert.equal(await restored.admit({ provider: 'claude' }, sample), 'admitted');
  assert.equal(restored.snapshot().seq, 3);
});

test('every applicable quota window must be current and below the line', () => {
  const policy = { quotaShare: 90, unmetered: false, extraUsage: false };
  const sample = {
    kind: 'metered',
    observedAt: 100,
    expiresAt: 200,
    windows: [{ usedPercent: 80 }],
  } as const;
  assert.equal(checkAdmission(policy, sample, 99, 150), 'admitted');
  assert.equal(checkAdmission(policy, sample, 100, 150), 'stale');
  assert.equal(checkAdmission(policy, sample, 99, 200), 'stale');
  assert.equal(
    checkAdmission(
      policy,
      { ...sample, windows: [...sample.windows, { usedPercent: 90 }] },
      99,
      150,
    ),
    'at-line',
  );
  assert.equal(
    checkAdmission(policy, { ...sample, windows: [{ usedPercent: 80, resetsAt: 141 }] }, 99, 150),
    'stale',
  );
  assert.equal(checkAdmission(policy, { kind: 'unmetered' }, undefined, 150), 'unmetered');
});
