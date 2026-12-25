import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BotServerEvent } from '@droidex/protocol';
import { botSnapshotSchema } from '@droidex/protocol/wire';
import { z } from 'zod/v3';
import { AccountUsage, UsageReadError } from '../providers/accountUsage.js';
import { readClaudeUsage } from '../providers/claude/claudeRateLimits.js';
import { HarnessLimits } from '../providers/harnessLimits.js';
import { storedDroidLogin } from '../testing/storedDroidLogin.js';
import { BotMutationError, BotService, checkAdmission, SAMPLE_MAX_AGE_MS } from './BotService.js';
import { BotStore, type BotCommitment, type BotRecord } from './botStore.js';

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

  await assert.rejects(bot.updateInstructions(0, 'Stale draft'), (error: unknown) => {
    assert.ok(error instanceof BotMutationError);
    assert.equal(error.code, 'stale');
    assert.deepEqual(error.current, { revision: 1, text: 'Verify the outcome.' });
    return true;
  });
  await assert.rejects(bot.updateInstructions(1, 'x'.repeat(snapshot.instructions.limit + 1)), {
    code: 'invalid',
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

test('a store from the first builds that handled chats still loads, with those chats', async (t) => {
  const directory = await history(t);
  const { path } = new BotStore(directory);
  await BotService.open(directory, () => undefined);
  const saved = JSON.parse(await readFile(path, 'utf8')) as { bot: Record<string, unknown> };
  const watch = { watchId: 'w_1', chat: 'p', reason: 'You started it.', since: 1 };
  Object.assign(saved.bot, { chatWatches: [watch], handledChats: ['a'] });
  await writeFile(path, JSON.stringify(saved));
  const { chatWatches = [] } = (await new BotStore(directory).load()) ?? {};
  assert.deepEqual(
    chatWatches.map(({ chat, handled }) => [chat, handled]),
    [
      ['p', undefined],
      ['a', true],
    ],
  );
});

test('reopening ignores interrupted temp writes and preserves unsupported or malformed documents', async (t) => {
  const directory = await history(t);
  const { path } = new BotStore(directory);
  const original = await BotService.open(directory, () => {});
  await writeFile(`${path}.interrupted.tmp`, '{"version":1,"bot":', 'utf8');
  const restored = await BotService.open(directory, () => {});
  assert.deepEqual(restored.snapshot(), original.snapshot());

  for (const [content, diagnostic] of [
    ['{"version":3,"bot":{}}', /Unsupported Bot store version 3/],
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
    restored.finishDecisionSettlement(open.id, decision.revision, 'wrong-event', 'settled'),
    { code: 'stale' },
  );
  const finished = await restored.finishDecisionSettlement(
    open.id,
    decision.revision,
    authority.eventId,
    'settled',
  );
  assert.equal(finished.state, 'approved');
  assert.equal(finished.result, 'callback-settled');
  assert.equal(decisions.length, 2);
  for (const view of decisions) {
    const serialized = JSON.stringify(view);
    assert.doesNotMatch(serialized, /bindingEpoch|policyRevision|eventId/);
  }
});

test('delegation and rules publish stale permissions in the policy update batch', async (t) => {
  const batches: Extract<BotServerEvent, { type: 'bot.batch' }>[] = [];
  const bot = await BotService.open(await history(t), (batch) => batches.push(batch));
  await bot.saveCommitment(undefined, commitment);
  const userChoice = await bot.openDecision({
    id: 'd_choice',
    commitmentId: commitment.commitmentId,
    subject: {
      kind: 'user-choice',
      question: 'Where should the draft go?',
      options: ['Library'],
    },
  });
  const { revision, ...delegation } = bot.snapshot().delegation;
  const policyUpdates = [
    () => bot.updateDelegation(revision, { ...delegation, quotaShare: 75 }),
    () => bot.updateRules(0, []),
  ];
  for (const [index, update] of policyUpdates.entries()) {
    const permission = {
      commitmentId: commitment.commitmentId,
      subject: {
        kind: 'gate-request',
        chat: 'child',
        toolCallId: 'call',
        action: 'save draft',
        reason: 'It is green',
      },
      bindingEpoch: 1,
    } as const;
    const open = await bot.openDecision({ ...permission, id: `d_open_${index}` });
    const pending = await bot.openDecision({ ...permission, id: `d_later_${index}` });
    const { decision: deferred } = await bot.beginDecisionSettlement(
      pending.id,
      pending.revision,
      { by: 'user', eventId: 'defer' },
      { kind: 'later' },
    );

    const before = batches.length;
    const seq = await update();
    assert.equal(batches.length, before + 1);
    const batch = batches.at(-1);
    assert.equal(batch?.seq, seq);
    assert.deepEqual(
      batch?.events.flatMap((event) =>
        event.kind === 'decisionChanged'
          ? [
              {
                id: event.decision.id,
                state: event.decision.state,
                revision: event.decision.revision,
              },
            ]
          : [],
      ),
      [open, deferred].map(({ id, revision }) => ({ id, state: 'stale', revision: revision + 1 })),
    );
    assert.deepEqual(
      bot.snapshot().decisions.map(({ id, state, revision }) => ({ id, state, revision })),
      [{ id: userChoice.id, state: 'open', revision: userChoice.revision }],
    );
    await assert.rejects(
      bot.beginDecisionSettlement(
        open.id,
        open.revision + 1,
        { by: 'user', eventId: 'approve' },
        {
          kind: 'approve',
        },
      ),
      { code: 'stale' },
    );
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
    windows: [{ usedPercent: 87 }],
  } as const;
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => bot.admit(login, sample))), [
    'admitted',
    'admitted',
    'stale',
  ]);

  const restored = await BotService.open(directory, () => {});
  assert.equal(await restored.admit(login, sample), 'stale');
  assert.equal(await restored.admit({ provider: 'claude' }, sample), 'admitted');
  assert.equal(restored.snapshot().seq, 4);
});

test('every applicable quota window must be current and below the line', () => {
  const policy = { quotaShare: 90, unmetered: false, extraUsage: false };
  const sample = {
    kind: 'metered',
    observedAt: 100,
    expiresAt: 200,
    windows: [{ usedPercent: 80 }],
  } as const;
  assert.equal(checkAdmission(policy, sample, [99], 150), 'admitted');
  // A turn the reading cannot show yet takes some of the room that is left.
  assert.equal(checkAdmission(policy, sample, [99, 100, 101], 150), 'admitted');
  assert.equal(checkAdmission(policy, sample, [100, 101, 102, 103, 104], 150), 'stale');
  assert.equal(checkAdmission(policy, sample, [], 200), 'stale');
  assert.equal(
    checkAdmission(
      policy,
      { ...sample, windows: [...sample.windows, { usedPercent: 90 }] },
      [],
      150,
    ),
    'at-line',
  );
  assert.equal(
    checkAdmission(policy, { ...sample, windows: [{ usedPercent: 80, resetsAt: 141 }] }, [], 150),
    'stale',
  );
  assert.equal(checkAdmission(policy, { kind: 'unmetered' }, undefined, 150), 'unmetered');
});

test('wired quota admission shares one reading only while there is room, across a restart, and handles Droid pools and grants', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(100_000);
  const directory = await history(t);
  const futureReset = 1_000_000;
  let codexBlocked = false;
  let droidMode: 'droid_core' | 'extra_usage' | 'refused' = 'droid_core';

  const usage = new AccountUsage({
    liveSession: () => undefined,
    readWithoutSession: (provider) => {
      if (provider === 'codex') {
        if (codexBlocked) return Promise.reject(new UsageReadError('rate limited', 60_000));
        return Promise.resolve({
          meters: [{ id: 'five', window: 'five_hour', usedPercent: 88, resetsAt: futureReset }],
        });
      }
      if (provider === 'droid') {
        return Promise.resolve({
          afterStandard: droidMode,
          ...(droidMode === 'extra_usage'
            ? { extra: { kind: 'extra_balance' as const, cents: 500 } }
            : {}),
          meters: [
            { id: 'standard_weekly', window: 'weekly', usedPercent: 100, resetsAt: futureReset },
            {
              id: 'core_weekly',
              window: 'weekly',
              model: 'Droid Core',
              usedPercent: 22,
              resetsAt: futureReset,
            },
          ],
        });
      }
      return Promise.resolve({ meters: [], unavailable: 'no_plan_limits' });
    },
    emit: () => undefined,
  });
  t.after(() => usage.close());
  const limits = new HarnessLimits(
    usage,
    (provider) => provider === 'codex' || provider === 'opencode',
    () => true,
    storedDroidLogin,
  );

  const bot = await BotService.open(directory, () => {}, limits);
  const codex = { provider: 'codex' } as const;

  // Simultaneous admissions on one login share the reading, which has room for one more turn.
  assert.deepEqual(await Promise.all([bot.admit(codex), bot.admit(codex)]), ['admitted', 'stale']);

  // A reread at the same timestamp or while refresh is unavailable admits none, even after restart.
  assert.equal(await bot.admit(codex), 'stale');
  t.mock.timers.tick(5_000);
  codexBlocked = true;
  const restored = await BotService.open(directory, () => {}, limits);
  assert.equal(await restored.admit(codex), 'stale');

  // Once a reading taken after that turn arrives, admission succeeds again.
  codexBlocked = false;
  t.mock.timers.tick(65_000);
  assert.equal(await restored.admit(codex), 'admitted');

  // Droid Standard over the line with afterStandard: droid_core blocks Standard but keeps Core eligible.
  const droid = { provider: 'droid' } as const;
  assert.equal(await restored.admit(droid, { pool: 'standard' }), 'at-line');
  assert.equal(await restored.admit(droid, { pool: 'core' }), 'admitted');
  assert.equal(await restored.admit(droid, { pool: 'core' }), 'admitted');

  // Droid Standard with afterStandard: extra_usage requires the user's extraUsage grant.
  droidMode = 'extra_usage';
  t.mock.timers.tick(SAMPLE_MAX_AGE_MS);
  assert.equal(await restored.admit(droid, { pool: 'standard' }), 'extra-usage');
  const { revision, ...delegation } = restored.snapshot().delegation;
  await restored.updateDelegation(revision, { ...delegation, extraUsage: true, unmetered: true });
  t.mock.timers.tick(1_000);
  assert.equal(await restored.admit(droid, { pool: 'standard' }), 'admitted');

  // Droid Standard with afterStandard: refused skips the login even when extraUsage is enabled.
  droidMode = 'refused';
  t.mock.timers.tick(SAMPLE_MAX_AGE_MS);
  assert.equal(await restored.admit(droid, { pool: 'standard' }), 'at-line');

  // Unmetered harnesses require the unmetered grant; unsigned-in harnesses never admit.
  assert.equal(await restored.admit({ provider: 'opencode' }), 'admitted');
  assert.equal(await restored.admit({ provider: 'devin' }), 'stale');
  const current = restored.snapshot().delegation;
  const { revision: nextRev, ...rest } = current;
  await restored.updateDelegation(nextRev, { ...rest, unmetered: false });
  assert.equal(await restored.admit({ provider: 'opencode' }), 'unmetered');
});

test('Claude cached readings admit no more than they have room for across immediate refresh or sidecar restart', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(200_000);
  const directory = await history(t);
  const resetsAt = new Date(300_000).toISOString();
  let cachedFromCli = false;

  const query = {
    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () =>
      Promise.resolve({
        session: {
          total_cost_usd: 0,
          total_api_duration_ms: 0,
          total_duration_ms: 0,
          total_lines_added: 0,
          total_lines_removed: 0,
          model_usage: {},
        },
        subscription_type: 'max',
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 88, resets_at: resetsAt },
          seven_day: { utilization: 40, resets_at: resetsAt },
          ...(cachedFromCli ? {} : { model_scoped: [] }),
        },
        behaviors: null,
      }),
  } as unknown as Parameters<typeof readClaudeUsage>[0];

  const openStack = async () => {
    const usage = new AccountUsage({
      liveSession: () => undefined,
      readWithoutSession: () => readClaudeUsage(query),
      emit: () => undefined,
    });
    t.after(() => usage.close());
    const limits = new HarnessLimits(
      usage,
      (provider) => provider === 'claude',
      () => false,
      storedDroidLogin,
    );
    const bot = await BotService.open(directory, () => {}, limits);
    return { bot };
  };

  const claude = { provider: 'claude' } as const;
  const first = await openStack();
  assert.equal(await first.bot.admit(claude), 'admitted');

  // Immediate refresh within Claude's 60s cache window refuses a second admission.
  t.mock.timers.tick(5_000);
  assert.equal(await first.bot.admit(claude), 'stale');

  // After reopening both BotService and AccountUsage, a cached CLI answer (model_scoped absent) fails closed.
  cachedFromCli = true;
  t.mock.timers.tick(5_000);
  const reopened = await openStack();
  assert.equal(await reopened.bot.admit(claude), 'stale');

  // Once the Claude endpoint answers fresh again (model_scoped present), admission succeeds.
  cachedFromCli = false;
  t.mock.timers.tick(5_000);
  assert.equal(await reopened.bot.admit(claude), 'admitted');
});

test('extra_usage still enforces unexhausted plan windows, shared Droid meters, and measured Claude paid usage', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(300_000);
  const directory = await history(t);
  const resetsAt = 1_000_000;

  let claudeScenario: 'remaining-at-line' | 'missing-paid-pct' | 'paid-at-line' | 'paid-room' =
    'remaining-at-line';
  let droidScenario: 'remaining-at-line' | 'shared-at-line' | 'room' = 'remaining-at-line';

  const usage = new AccountUsage({
    liveSession: () => undefined,
    readWithoutSession: (provider) => {
      if (provider === 'claude') {
        if (claudeScenario === 'remaining-at-line') {
          return Promise.resolve({
            meters: [
              { id: 'five_hour', window: 'five_hour', usedPercent: 100, resetsAt },
              { id: 'seven_day', window: 'weekly', usedPercent: 95, resetsAt },
            ],
            extra: { kind: 'extra_usage' as const, usedPercent: 10 },
          });
        }
        if (claudeScenario === 'missing-paid-pct') {
          return Promise.resolve({
            meters: [
              { id: 'five_hour', window: 'five_hour', usedPercent: 100, resetsAt },
              { id: 'seven_day', window: 'weekly', usedPercent: 40, resetsAt },
            ],
            extra: { kind: 'extra_usage' as const },
          });
        }
        return Promise.resolve({
          meters: [
            { id: 'five_hour', window: 'five_hour', usedPercent: 100, resetsAt },
            { id: 'seven_day', window: 'weekly', usedPercent: 40, resetsAt },
          ],
          extra: {
            kind: 'extra_usage' as const,
            usedPercent: claudeScenario === 'paid-at-line' ? 90 : 15,
          },
        });
      }
      return Promise.resolve({
        afterStandard: 'extra_usage' as const,
        extra: { kind: 'extra_balance' as const, cents: 500 },
        meters:
          droidScenario === 'remaining-at-line'
            ? [
                { id: 'standard_fiveHour', window: 'five_hour', usedPercent: 100, resetsAt },
                { id: 'standard_weekly', window: 'weekly', usedPercent: 95, resetsAt },
              ]
            : droidScenario === 'shared-at-line'
              ? [
                  { id: 'standard_fiveHour', window: 'five_hour', usedPercent: 100, resetsAt },
                  {
                    id: 'core_weekly',
                    window: 'weekly',
                    model: 'Droid Core',
                    usedPercent: 20,
                    resetsAt,
                  },
                  { id: 'account_monthly', window: 'monthly', usedPercent: 95, resetsAt },
                ]
              : [
                  { id: 'standard_fiveHour', window: 'five_hour', usedPercent: 100, resetsAt },
                  { id: 'standard_weekly', window: 'weekly', usedPercent: 40, resetsAt },
                  { id: 'account_monthly', window: 'monthly', usedPercent: 30, resetsAt },
                ],
      });
    },
    emit: () => undefined,
  });
  t.after(() => usage.close());
  const limits = new HarnessLimits(
    usage,
    (provider) => provider === 'claude',
    () => true,
    storedDroidLogin,
  );
  const bot = await BotService.open(directory, () => {}, limits);
  const { revision, ...delegation } = bot.snapshot().delegation;
  await bot.updateDelegation(revision, { ...delegation, quotaShare: 90, extraUsage: true });

  const claude = { provider: 'claude' } as const;
  const droid = { provider: 'droid' } as const;

  // Claude: unexhausted weekly window at 95% still blocks admission under extra_usage.
  assert.equal(await bot.admit(claude), 'at-line');

  // Claude: missing paid extra_usage utilization fails closed to stale instead of admitting.
  claudeScenario = 'missing-paid-pct';
  t.mock.timers.tick(65_000);
  assert.equal(await bot.admit(claude), 'stale');

  // Claude: paid usage at/above quotaShare blocks; below quotaShare admits.
  claudeScenario = 'paid-at-line';
  t.mock.timers.tick(65_000);
  assert.equal(await bot.admit(claude), 'at-line');

  claudeScenario = 'paid-room';
  t.mock.timers.tick(65_000);
  assert.equal(await bot.admit(claude), 'admitted');

  // Droid: unexhausted Standard window at 95% still blocks under extra_usage.
  assert.equal(await bot.admit(droid, { pool: 'standard' }), 'at-line');

  // Droid: shared account meter at 95% blocks both Standard extra_usage and Core.
  droidScenario = 'shared-at-line';
  t.mock.timers.tick(65_000);
  assert.equal(await bot.admit(droid, { pool: 'standard' }), 'at-line');
  t.mock.timers.tick(65_000);
  assert.equal(await bot.admit(droid, { pool: 'core' }), 'at-line');

  // Droid: once remaining Standard and shared meters are below quotaShare, extra_usage admits.
  droidScenario = 'room';
  t.mock.timers.tick(65_000);
  assert.equal(await bot.admit(droid, { pool: 'standard' }), 'admitted');
});

test('a delegation commit carries the Customize view it leaves, in its own batch', async (t) => {
  const batches: BotServerEvent[] = [];
  const bot = await BotService.open(await history(t), (batch) => batches.push(batch));
  const { revision, ...delegation } = bot.snapshot().delegation;
  const quota = [{ login: { provider: 'codex' as const }, state: 'at-line' as const }];
  bot.projections.projectHarnesses = ({ quotaShare }) => ({
    customize: [],
    quota: quotaShare === 10 ? quota : [],
  });
  await bot.updateDelegation(revision, { ...delegation, quotaShare: 10 });
  const last = batches.at(-1);
  assert.ok(last?.type === 'bot.batch');
  assert.deepEqual(last.events, [
    { kind: 'changed', changes: { delegation: bot.snapshot().delegation, customize: [], quota } },
  ]);
});

test('a delegation batch never carries an older harness reading than a snapshot returned during its save', async (t) => {
  const batches: BotServerEvent[] = [];
  const bot = await BotService.open(await history(t), (batch) => batches.push(batch));
  const { revision, ...delegation } = bot.snapshot().delegation;
  let usedPercent = 5;
  bot.projections.projectHarnesses = () => ({
    customize: [],
    quota: [{ login: { provider: 'codex' }, state: 'below', usedPercent }],
  });
  const save = BotStore.prototype.save;
  t.mock.method(BotStore.prototype, 'save', async function (this: BotStore, record: BotRecord) {
    const saved = await save.call(this, record);
    usedPercent = 80;
    assert.equal(bot.snapshot().quota[0]?.usedPercent, 80);
    return saved;
  });
  const seq = await bot.updateDelegation(revision, { ...delegation, quotaShare: 90 });
  const last = batches.at(-1);
  assert.ok(last?.type === 'bot.batch' && last.seq === seq);
  const [event] = last.events;
  assert.ok(event?.kind === 'changed');
  assert.equal(event.changes.quota?.[0]?.usedPercent, 80);
});
