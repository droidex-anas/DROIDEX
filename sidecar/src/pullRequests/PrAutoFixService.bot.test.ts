import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deferred } from '../testing/deferred.js';
import {
  PrAutoFixService,
  type BotPrFeedbackBatch,
  type BotPrSignal,
  type BotPrWatchRegistration,
} from './PrAutoFixService.js';
import { PrAutoFixStore } from './prAutoFixStore.js';

const comment = (id: string, login = 'bot') => ({
  id,
  body: `issue-${id}`,
  updatedAt: 'now',
  author: { login },
});
const failure = {
  name: 'lint',
  status: 'COMPLETED',
  conclusion: 'FAILURE',
  detailsUrl: 'https://github.com/o/r/actions/runs/32/job/1',
};

test('Bot PR watches share the single poller, enforce one fix owner per PR, route failures only to the owner child, and emit deduped typed signals', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pr-bot-watch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const prUrl = 'https://github.com/o/r/pull/42';
  const view: {
    url: string;
    number: number;
    author: { login: string };
    state: string;
    mergeable: string;
    isDraft: boolean;
    headRefOid: string;
    headRefName: string;
    reviewDecision: string | null;
    statusCheckRollup: Array<Record<string, unknown>>;
  } = {
    url: prUrl,
    number: 42,
    author: { login: 'owner' },
    state: 'OPEN',
    mergeable: 'MERGEABLE',
    isDraft: false,
    headRefOid: 'aaaa1111',
    headRefName: 'bot/fix',
    reviewDecision: 'APPROVED',
    statusCheckRollup: [failure],
  };
  let requiredChecksReply: () => string = () => {
    throw Object.assign(new Error('fail'), {
      code: 1,
      stdout: JSON.stringify([{ name: 'lint', state: 'FAILURE', bucket: 'fail' }]),
    });
  };
  let pollFailure: Error | undefined;
  const comments: Array<{
    id: string;
    body: string;
    updatedAt: string;
    author: { login: string };
  }> = [];
  const emittedEvents: unknown[] = [];
  const signals: BotPrSignal[] = [];
  const delivered: Array<{ chat: string; batch: BotPrFeedbackBatch }> = [];
  const ended: Array<{ watchId: string; reason: string }> = [];
  let bindingValid = true;
  let deliverMode: 'accepted' | 'unavailable' | 'reject-settle' = 'accepted';
  let holdSettle: ReturnType<typeof deferred<void>> | undefined;

  const service = new PrAutoFixService(
    new PrAutoFixStore(dir),
    {
      cwd: () => dir,
      isBotSession: (chat) => chat.startsWith('bot-'),
      emit: (event) => {
        emittedEvents.push(event);
      },
      canRunOutsideWatch: () => true,
      deliver: async () => assert.fail('Ordinary delivery must not run for a Bot PR watch'),
    },
    async (args) => {
      if (pollFailure) throw pollFailure;
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(view);
      if (args[0] === 'pr' && args[1] === 'checks') return requiredChecksReply();
      if (args[0] === 'api') {
        return JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                comments: { nodes: comments },
                reviews: { nodes: [] },
                reviewThreads: { nodes: [] },
              },
            },
          },
        });
      }
      return '';
    },
  );
  t.after(() => service.close());

  service.setBotHost({
    verifyBinding: async () => bindingValid,
    deliverFix: async (watch, batch) => {
      delivered.push({ chat: watch.chat, batch });
      if (deliverMode === 'unavailable') return { status: 'unavailable', error: 'Child offline.' };
      if (deliverMode === 'reject-settle') {
        return { status: 'accepted', settled: Promise.reject(new Error('turn crashed')) };
      }
      return { status: 'accepted', settled: holdSettle ? holdSettle.promise : Promise.resolve() };
    },
    onSignal: (signal) => {
      signals.push(signal);
    },
    onWatchEnded: (watchId, reason) => {
      ended.push({ watchId, reason });
    },
  });

  const reg: BotPrWatchRegistration = {
    watchId: 'w_1',
    commitmentId: 'c_1',
    chat: 'bot-writer',
    bindingEpoch: 1,
    prUrl,
    prNumber: 42,
    repoCwd: dir,
    branch: 'bot/fix',
    until: Date.now() + 60_000,
  };
  service.registerBotWatch(reg, { pollNow: false });

  // Hidden from ordinary views, and blocks ordinary + second Bot owners and second slot on same chat.
  assert.equal(service.status('bot-writer'), null);
  assert.deepEqual(service.snapshot(), []);
  assert.equal(service.watching(prUrl), true);
  assert.throws(() => service.registerBotWatch({ ...reg, watchId: 'w_2' }), /already has a live/);
  assert.throws(
    () => service.registerBotWatch({ ...reg, watchId: 'w_2', chat: 'bot-other' }),
    /one fix owner per pull request/,
  );
  await assert.rejects(
    service.set({ type: 'pr_autofix.set', enabled: true, appSessionId: 'ordinary', prUrl }),
    /Bot already owns/,
  );

  // 1. Failing check reaches owner child only; no green signal emitted.
  await service.checkBotWatch('bot-writer');
  await new Promise(setImmediate);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].chat, 'bot-writer');
  assert.equal(signals.length, 0);
  assert.deepEqual(emittedEvents, []);

  // 2. Same check still failing at a new head triggers a plateau signal.
  view.headRefOid = 'bbbb2222';
  await service.checkBotWatch('bot-writer');
  await new Promise(setImmediate);
  assert.equal(signals.filter((s) => s.kind === 'plateau').length, 1);
  assert.deepEqual(signals[0].failingChecks, ['lint']);

  // 3. Empty rollup is never green.
  view.headRefOid = 'cccc3333';
  view.statusCheckRollup = [];
  requiredChecksReply = () => {
    throw Object.assign(new Error('empty'), { code: 1, stderr: 'no required checks reported' });
  };
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'green').length, 0);

  // 4. All required checks pass -> emits green and ready-to-merge once; repeat poll dedupes.
  view.statusCheckRollup = [{ name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  requiredChecksReply = () => JSON.stringify([{ name: 'lint', state: 'SUCCESS', bucket: 'pass' }]);
  await service.checkBotWatch('bot-writer');
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'green').length, 1);
  assert.equal(signals.filter((s) => s.kind === 'ready-to-merge').length, 1);

  // 5. New comment at the same head wakes owner child, suppresses ready-to-merge while active,
  // then emits one new ready-to-merge signal after the fix turn finishes (different sourceRevision).
  holdSettle = deferred<void>();
  comments.push(comment('c_new'));
  const deliveriesBefore = delivered.length;
  await service.checkBotWatch('bot-writer');
  assert.equal(delivered.length, deliveriesBefore + 1);
  assert.equal(signals.filter((s) => s.kind === 'ready-to-merge').length, 1);
  holdSettle.resolve(undefined);
  holdSettle = undefined;
  await new Promise(setImmediate);
  await service.checkBotWatch('bot-writer');
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'ready-to-merge').length, 2);

  // 6. Failed fix delivery emits fix-failed.
  deliverMode = 'unavailable';
  comments.push(comment('c_fail'));
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'fix-failed').length, 1);

  // 7. Merged PR emits merged signal and ends the watch without waking child.
  deliverMode = 'accepted';
  view.state = 'MERGED';
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'merged').length, 1);
  assert.deepEqual(ended, [{ watchId: 'w_1', reason: 'merged' }]);
  assert.equal(service.watching(prUrl), false);

  // 8. Persistent poll errors emit watch-error after 3 consecutive failures, and invalid binding ends watch.
  view.state = 'OPEN';
  service.registerBotWatch({ ...reg, watchId: 'w_err', bindingEpoch: 2 }, { pollNow: false });
  pollFailure = new Error('network error');
  await service.checkBotWatch('bot-writer');
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'watch-error').length, 0);
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'watch-error').length, 1);
  pollFailure = undefined;

  bindingValid = false;
  await service.checkBotWatch('bot-writer');
  assert.deepEqual(ended.at(-1), { watchId: 'w_err', reason: 'binding-invalid' });
});
