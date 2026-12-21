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
import type { GhRunner } from './prSnapshot.js';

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

function isChecksGraphql(args: string[]): boolean {
  return (
    args[0] === 'api' && args[1] === 'graphql' && args.some((a) => a.includes('refUpdateRule'))
  );
}

test('Bot PR watches share the single poller, enforce one fix owner per PR, keep ordinary Project alerts independent, and emit deduped typed signals', async (t) => {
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
    baseRefName: string;
    isCrossRepository: boolean;
    headRepository: { name: string };
    headRepositoryOwner: { login: string };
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
    baseRefName: 'main',
    isCrossRepository: false,
    headRepository: { name: 'r' },
    headRepositoryOwner: { login: 'o' },
    reviewDecision: 'APPROVED',
    statusCheckRollup: [failure],
  };
  let requiredContexts: string[] = ['lint'];
  let headContexts: Array<Record<string, unknown>> = [
    {
      __typename: 'CheckRun',
      name: 'lint',
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      isRequired: true,
    },
  ];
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
      if (args[0] === 'api' && args.some((a) => a.includes('/rules/branches/')))
        return JSON.stringify([]);
      if (isChecksGraphql(args)) {
        return JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                headRefOid: view.headRefOid,
                baseRefName: view.baseRefName,
                baseRef: { refUpdateRule: { requiredStatusCheckContexts: requiredContexts } },
                commits: {
                  nodes: [
                    {
                      commit: {
                        oid: view.headRefOid,
                        statusCheckRollup: {
                          contexts: {
                            nodes: headContexts,
                            pageInfo: { hasNextPage: false, endCursor: null },
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        });
      }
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

  // Hidden from ordinary views; does NOT suppress ordinary Project CI alerts (`watching()` stays false),
  // while `hasPrOwner()` still enforces single fix owner across Bot and ordinary chats.
  assert.equal(service.status('bot-writer'), null);
  assert.deepEqual(service.snapshot(), []);
  assert.equal(service.watching(prUrl), false);
  assert.equal(service.hasPrOwner(prUrl), true);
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

  // 3. Empty rollup (even with zero required checks) is never green.
  view.headRefOid = 'cccc3333';
  view.statusCheckRollup = [];
  requiredContexts = [];
  headContexts = [];
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'green').length, 0);

  // 4. Missing required check (not yet reported) is never green even when another check passes.
  requiredContexts = ['lint', 'security'];
  headContexts = [
    {
      __typename: 'CheckRun',
      name: 'lint',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      isRequired: true,
    },
  ];
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'green').length, 0);

  // 5. All required checks pass -> emits green and ready-to-merge once; repeat poll dedupes.
  requiredContexts = ['lint'];
  view.statusCheckRollup = [{ name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  headContexts = [
    {
      __typename: 'CheckRun',
      name: 'lint',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      isRequired: true,
    },
  ];
  await service.checkBotWatch('bot-writer');
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'green').length, 1);
  assert.equal(signals.filter((s) => s.kind === 'ready-to-merge').length, 1);

  // 6. New comment at the same head wakes owner child, suppresses ready-to-merge while active,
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

  // 7. Failed fix delivery emits fix-failed.
  deliverMode = 'unavailable';
  comments.push(comment('c_fail'));
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'fix-failed').length, 1);

  // 8. Merged PR emits merged signal and ends the watch without waking child.
  deliverMode = 'accepted';
  view.state = 'MERGED';
  await service.checkBotWatch('bot-writer');
  assert.equal(signals.filter((s) => s.kind === 'merged').length, 1);
  assert.deepEqual(ended, [{ watchId: 'w_1', reason: 'merged' }]);
  assert.equal(service.hasPrOwner(prUrl), false);

  // 9. Persistent poll errors emit watch-error after 3 consecutive failures, and invalid binding ends watch.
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

test('pollBotWatch skips wake when required checks observe headChanged, and retries green signal if onSignal fails', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pr-bot-head-green-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const prUrl = 'https://github.com/o/r/pull/77';
  let graphqlHead = 'bbbb2222';
  const view = {
    number: 77,
    url: prUrl,
    author: { login: 'owner' },
    state: 'OPEN',
    mergeable: 'MERGEABLE',
    isDraft: false,
    headRefOid: 'aaaa1111',
    headRefName: 'bot/fix',
    baseRefName: 'main',
    isCrossRepository: false,
    headRepository: { name: 'r' },
    headRepositoryOwner: { login: 'o' },
    reviewDecision: 'APPROVED',
    statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }],
  };
  let headContexts: Record<string, unknown>[] = [];
  const run: GhRunner = async (args) => {
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(view);
    if (args[0] === 'api' && args.some((a) => a.includes('/rules/branches/'))) {
      return JSON.stringify([]);
    }
    if (
      args[0] === 'api' &&
      args[1] === 'graphql' &&
      args.some((a) => a.includes('refUpdateRule'))
    ) {
      return JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              headRefOid: graphqlHead,
              baseRefName: 'main',
              baseRef: { refUpdateRule: { requiredStatusCheckContexts: ['ci'] } },
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: graphqlHead,
                      statusCheckRollup: {
                        contexts: {
                          nodes: headContexts,
                          pageInfo: { hasNextPage: false, endCursor: null },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      });
    }
    if (args[0] === 'api') {
      return JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              comments: { nodes: [] },
              reviews: { nodes: [] },
              reviewThreads: { nodes: [] },
            },
          },
        },
      });
    }
    return '';
  };

  const service = new PrAutoFixService(
    new PrAutoFixStore(dir),
    {
      cwd: () => '/repo',
      isBotSession: (id) => id === 'bot-writer',
      canRunOutsideWatch: () => true,
      deliver: () => Promise.reject(new Error('unexpected ordinary delivery')),
      emit: () => undefined,
    },
    run,
  );
  t.after(() => service.close());

  let fixDeliveries = 0;
  let failGreenSignal = true;
  const recordedSignals: { signal: BotPrSignal; lastGreenHead?: string }[] = [];
  service.setBotHost({
    verifyBinding: async () => true,
    deliverFix: async () => {
      fixDeliveries += 1;
      return { status: 'accepted', settled: Promise.resolve() };
    },
    onSignal: async (signal, pollerState) => {
      if (signal.kind === 'green' && failGreenSignal) {
        failGreenSignal = false;
        throw new Error('transient store write error');
      }
      recordedSignals.push({ signal, lastGreenHead: pollerState?.lastGreenHead });
    },
  });

  service.registerBotWatch(
    {
      watchId: 'w_head_green',
      commitmentId: 'c_1',
      chat: 'bot-writer',
      bindingEpoch: 1,
      prUrl,
      prNumber: 77,
      repoCwd: '/repo',
      branch: 'bot/fix',
      until: Date.now() + 60_000,
    },
    { pollNow: false },
  );

  // 1. Head moved while reading required checks -> must NOT wake child with superseded head aaaa1111.
  await service.checkBotWatch('bot-writer');
  assert.equal(fixDeliveries, 0);
  assert.equal(recordedSignals.length, 0);

  // 2. Green check arrives at bbbb2222, first onSignal throws -> next poll MUST retry green with lastGreenHead.
  view.headRefOid = 'bbbb2222';
  graphqlHead = 'bbbb2222';
  view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  headContexts = [
    {
      __typename: 'CheckRun',
      name: 'ci',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      isRequired: true,
    },
  ];
  await service.checkBotWatch('bot-writer');
  assert.equal(recordedSignals.filter((r) => r.signal.kind === 'green').length, 0);

  await service.checkBotWatch('bot-writer');
  const greens = recordedSignals.filter((r) => r.signal.kind === 'green');
  assert.equal(greens.length, 1);
  assert.equal(greens[0].lastGreenHead, 'bbbb2222');
});
