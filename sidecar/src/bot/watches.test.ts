import assert from 'node:assert/strict';
import test from 'node:test';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { BotRuntime } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { nextBotDeadline } from './botTimers.js';
import {
  createWaiter,
  fakeHost,
  READER_CHAT,
  setupWatchHarness,
  WRITER_CHAT,
  WRITER_TWO,
} from './watchesTestSupport.js';

test('pr_status enforces repo grants & strict green semantics, watch_set enforces fork/repo/branch binding & single owner, and watch_cancel / chat_stop unregister', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  await h.reserveChild(READER_CHAT, 'investigate', 'bot/ship');

  const prStatusHandler = h.served.handlers.pr_status;
  const watchSetHandler = h.served.handlers.watch_set;
  const watchCancelHandler = h.served.handlers.watch_cancel;
  assert.ok(prStatusHandler && watchSetHandler && watchCancelHandler);

  // One writer per branch: a second writer on bot/ship (even on another commitment) is refused.
  await h.service.createCommitment(
    { actionId: 'c_act_2', fingerprint: 'c_fp_2' },
    {
      commitmentId: 'c_2',
      title: 'Other PR',
      goal: 'Other',
      scope: 'repo',
      sourceMessageId: 'm2',
      status: 'running',
      preview: 'Running',
      criteria: [{ id: 'k2', text: 'Green CI', evidence: 'ci', state: 'missing' }],
      outputs: [],
      changedAt: 2,
      createdAt: 2,
    },
  );
  await assert.rejects(
    h.reserveChild(WRITER_TWO, 'implement', 'bot/ship', 'c_2'),
    /already owns branch bot\/ship/,
  );

  // pr_status MUST refuse an ungranted repository instead of falling back to an unrelated checkout.
  await assert.rejects(
    prStatusHandler({ pr: 'https://github.com/ungranted/other/pull/9' }),
    /Grant this repository/,
  );

  // pr_status rejects a snapshot whose returned URL does not match the granted repository.
  h.view.url = 'https://github.com/wrong/repo/pull/42';
  await assert.rejects(prStatusHandler({ pr: h.prUrl }), /does not match the granted repository/);
  h.view.url = h.prUrl;

  // pr_status returns green = false when required checks are empty/missing, and true when all pass.
  h.setChecks([], []);
  const emptyStatus = (await prStatusHandler({ pr: h.prUrl })) as {
    checks: { status: string; green: boolean };
  };
  assert.equal(emptyStatus.checks.status, 'empty');
  assert.equal(emptyStatus.checks.green, false);

  h.setChecks(
    ['ci'],
    [
      {
        __typename: 'CheckRun',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        isRequired: true,
      },
    ],
  );
  const greenStatus = (await prStatusHandler({ pr: h.prUrl })) as {
    checks: { status: string; green: boolean };
  };
  assert.equal(greenStatus.checks.status, 'passed');
  assert.equal(greenStatus.checks.green, true);

  // Open a real Home turn by sending a user message with a held settle promise so turn() is active.
  let settleTurn: (() => void) | undefined;
  const origCreate = h.host.host.create;
  h.host.host.create = async (_cmd, id, launch) => {
    h.host.exists.add(id);
    h.host.live.add(id);
    if (launch.firstTurn) {
      h.host.delivered.push({
        id,
        prompt: launch.firstTurn.prompt() ?? '',
        deliveryId: launch.firstTurn.deliveryId ?? '',
      });
      launch.firstTurn.dispatched(
        Promise.resolve<AutomationDeliveryReceipt>({
          status: 'accepted',
          settled: new Promise<void>((resolve) => {
            settleTurn = resolve;
          }),
        }),
      );
      h.progressed();
    }
    return true;
  };
  await h.runtime.send('watch PR 42');
  await h.waitFor(() => settleTurn !== undefined);
  h.host.host.create = origCreate;

  const until = new Date(Date.now() + 60_000).toISOString();

  // Read-only child is refused.
  await assert.rejects(
    watchSetHandler({
      commitmentId: 'c_1',
      kind: 'pr',
      pr: h.prUrl,
      chat: READER_CHAT,
      until,
      reason: 'watch CI',
    }),
    /read-only child/,
  );

  // Wrong repo is refused.
  await assert.rejects(
    watchSetHandler({
      commitmentId: 'c_1',
      kind: 'pr',
      pr: 'https://github.com/other/repo/pull/42',
      chat: WRITER_CHAT,
      until,
      reason: 'watch CI',
    }),
    /different repository/,
  );

  // Fork PR with matching base repo and matching branch name MUST be refused.
  h.view.isCrossRepository = true;
  h.view.headRepositoryOwner = { login: 'external-fork' };
  await assert.rejects(
    watchSetHandler({
      commitmentId: 'c_1',
      kind: 'pr',
      pr: h.prUrl,
      chat: WRITER_CHAT,
      until,
      reason: 'watch CI',
    }),
    /fork or different head repository/,
  );
  h.view.isCrossRepository = false;
  h.view.headRepositoryOwner = { login: 'o' };

  // Wrong PR branch is refused.
  h.view.headRefName = 'other-branch';
  await assert.rejects(
    watchSetHandler({
      commitmentId: 'c_1',
      kind: 'pr',
      pr: h.prUrl,
      chat: WRITER_CHAT,
      until,
      reason: 'watch CI',
    }),
    /not the writer child branch/,
  );
  h.view.headRefName = 'bot/ship';

  // Valid PR watch succeeds, registers on PrAutoFixService (`hasPrOwner` true, `watching` false).
  const created = (await watchSetHandler({
    commitmentId: 'c_1',
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until,
    reason: 'watch CI',
  })) as { watchId: string };
  assert.equal(h.prAutoFix.hasPrOwner(h.prUrl), true);
  assert.equal(h.prAutoFix.watching(h.prUrl), false);

  // Second watch on same chat is refused (one slot per chat).
  await assert.rejects(
    watchSetHandler({
      commitmentId: 'c_1',
      kind: 'pr',
      pr: h.prUrl,
      chat: WRITER_CHAT,
      until,
      reason: 'second watch',
    }),
    /already has a live/,
  );

  // Cancel unregisters from PrAutoFixService.
  await watchCancelHandler({ watchId: created.watchId });
  assert.equal(h.prAutoFix.hasPrOwner(h.prUrl), false);

  // Re-create watch and verify chat_stop ends and unregisters it.
  await watchSetHandler({
    commitmentId: 'c_1',
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until,
    reason: 'watch again',
  });
  assert.equal(h.prAutoFix.hasPrOwner(h.prUrl), true);
  await h.service.cancelChild(WRITER_CHAT);
  assert.equal(h.prAutoFix.hasPrOwner(h.prUrl), false);

  // watch_set also accepts a time watch and watch_cancel cancels it.
  const timeWatch = (await watchSetHandler({
    commitmentId: 'c_1',
    kind: 'time',
    at: new Date(Date.now() + 30_000).toISOString(),
    until,
    reason: 'follow up',
  })) as { watchId: string };
  await watchCancelHandler({ watchId: timeWatch.watchId });
  assert.equal(
    h.service.readRecord().watches.find((w) => w.watchId === timeWatch.watchId)?.state,
    'cancelled',
  );

  settleTurn!();
  await h.waitFor(
    () => h.service.readRecord().delivery === undefined && !h.service.readRecord().home.busy,
  );
  h.runtime.stop();
});

test('time watch fires once at its deadline with a fake clock and leaves zero idle wakes', async (t) => {
  const h = await setupWatchHarness(t);
  const base = Date.now();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: base });

  const at = base + 5_000;
  const until = base + 10_000;
  await h.service.createWatch({
    watchId: 'w_time',
    kind: 'time',
    commitmentId: 'c_1',
    at,
    until,
    reason: 'check deploy status',
    state: 'active',
    createdAt: base,
  });
  assert.equal(nextBotDeadline(h.service.readRecord()), at);

  t.mock.timers.tick(4_999);
  await new Promise(setImmediate);
  assert.equal(h.host.delivered.length, 0);

  t.mock.timers.tick(1);
  await h.waitFor(
    () =>
      h.host.delivered.length === 1 &&
      h.service.readRecord().delivery === undefined &&
      !h.service.readRecord().home.busy &&
      nextBotDeadline(h.service.readRecord()) === undefined,
  );
  assert.equal(h.host.delivered.length, 1);
  assert.match(h.host.delivered[0].prompt, /check deploy status/);
  assert.equal(h.service.readRecord().watches[0].state, 'fired');

  assert.equal(nextBotDeadline(h.service.readRecord()), undefined);
  t.mock.timers.tick(600_000);
  await new Promise(setImmediate);
  assert.equal(h.host.delivered.length, 1);
  h.runtime.stop();
});

test('PR signals reach Home inbox and deduplicate across sidecar restart by (pr, head, kind, bindingEpoch, sourceRevision)', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const until = Date.now() + 60_000;
  await h.service.createWatch({
    watchId: 'w_dedupe',
    kind: 'pr',
    commitmentId: 'c_1',
    pr: h.prUrl,
    prNumber: 42,
    repo: 'github.com/o/r',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    branch: 'bot/ship',
    until,
    reason: 'watch green',
    state: 'active',
    createdAt: Date.now(),
    emittedSignals: [],
  });
  h.prAutoFix.registerBotWatch(
    {
      watchId: 'w_dedupe',
      commitmentId: 'c_1',
      chat: WRITER_CHAT,
      bindingEpoch: 1,
      prUrl: h.prUrl,
      prNumber: 42,
      repoCwd: h.worktree,
      branch: 'bot/ship',
      until,
    },
    { pollNow: false },
  );

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  await h.waitFor(() => h.service.readRecord().inbox.filter((i) => i.source === 'pr').length === 2);

  h.runtime.stop();
  const w2 = createWaiter();
  const restartedService = await BotService.open(h.dir, () => {
    w2.progressed();
  });
  const f2 = fakeHost(w2.progressed);
  f2.exists.add(WRITER_CHAT);
  f2.live.add(WRITER_CHAT);
  const restartedRuntime = new BotRuntime(
    restartedService,
    f2.host,
    undefined,
    undefined,
    h.prAutoFix,
  );
  t.after(() => restartedRuntime.stop());
  await restartedRuntime.start();
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  await new Promise(setImmediate);
  await restartedService.endHomeTurn();

  assert.equal(
    restartedService.readRecord().inbox.filter((item) => item.source === 'pr').length,
    2,
  );
  restartedRuntime.stop();
});

test('Activity follows required checks on the same head, and only those, without waking Home', async (t) => {
  const { service, runtime, reserveChild, prAutoFix, prUrl, view, setChecks } =
    await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const ci = () => runtime.commitment('c_1').detail.pullRequests[0]?.ci;
  const report = (status: string, conclusion: string | null) => {
    view.statusCheckRollup = [{ name: 'ci', status, conclusion }];
    setChecks(
      ['ci'],
      [{ __typename: 'CheckRun', name: 'ci', status, conclusion, isRequired: true }],
    );
  };
  await service.createWatch({
    watchId: 'w_1',
    kind: 'pr',
    commitmentId: 'c_1',
    pr: prUrl,
    prNumber: 42,
    repo: 'github.com/o/r',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    branch: 'bot/ship',
    until: Date.now() + 3_600_000,
    reason: 'Land it',
    state: 'active',
    createdAt: Date.now(),
    emittedSignals: [],
  });
  const child = service.readRecord().intents.find((intent) => intent.child)?.child;
  assert.ok(child);
  prAutoFix.registerBotWatch({
    watchId: 'w_1',
    commitmentId: 'c_1',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    prUrl,
    prNumber: 42,
    repoCwd: child.workspace.cwd,
    branch: 'bot/ship',
    until: Date.now() + 3_600_000,
  });
  await prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(ci(), 'passed');
  const signals = () => {
    const [watch] = service.readRecord().watches;
    return watch?.kind === 'pr' ? watch.emittedSignals.length : undefined;
  };
  const woken = signals();

  report('IN_PROGRESS', null);
  await prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(ci(), 'pending');
  report('COMPLETED', 'SUCCESS');
  await prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(ci(), 'passed');

  // Every reported check passed, but one newly required has not reported at this head.
  const passed = {
    __typename: 'CheckRun',
    name: 'ci',
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    isRequired: true,
  };
  setChecks(['ci', 'e2e'], [passed]);
  await prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(ci(), 'pending');

  // An optional check still running holds nothing back.
  const lint = { name: 'lint', status: 'IN_PROGRESS', conclusion: null };
  view.statusCheckRollup.push(lint);
  setChecks(['ci'], [passed, { __typename: 'CheckRun', ...lint, isRequired: false }]);
  await prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(ci(), 'passed');
  assert.equal(signals(), woken);
});

test('pr_status rejects when repository grant is revoked mid-request, and green signal atomically commits lastGreenHead with Home wake', async (t) => {
  const h = await setupWatchHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const prStatusHandler = h.served.handlers.pr_status;
  assert.ok(prStatusHandler);

  // Finding 5: revoke workspace grant while readPrStatus is in flight -> pr_status must reject.
  let releaseView!: () => void;
  let viewEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    viewEntered = resolve;
  });
  h.setOnViewPr(async () => {
    viewEntered();
    await new Promise<void>((resolve) => {
      releaseView = resolve;
    });
  });

  const pendingStatus = prStatusHandler({ pr: h.prUrl });
  await entered;
  const { revision, ...delegation } = h.service.readRecord().delegation;
  await h.service.updateDelegation(revision, { ...delegation, workspaces: [] });
  releaseView();
  await assert.rejects(pendingStatus, /Grant this repository/);
  h.setOnViewPr(undefined);

  // Restore grant for Finding 6b atomic green commit check.
  const rev2 = h.service.readRecord().delegation.revision;
  await h.service.updateDelegation(rev2, { ...delegation, workspaces: [h.repo] });

  const until = Date.now() + 60_000;
  await h.service.createWatch({
    watchId: 'w_atomic_green',
    kind: 'pr',
    commitmentId: 'c_1',
    pr: h.prUrl,
    prNumber: 42,
    repo: 'github.com/o/r',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    branch: 'bot/ship',
    until,
    reason: 'watch green atomically',
    state: 'active',
    createdAt: Date.now(),
    pollerState: {
      baseline: true,
      seenFailedChecks: [],
      seenCommentIds: [],
      seenReviewIds: [],
      seenThreadIds: [],
      attemptedChecks: {},
    },
    emittedSignals: [],
  });
  h.prAutoFix.registerBotWatch(
    {
      watchId: 'w_atomic_green',
      commitmentId: 'c_1',
      chat: WRITER_CHAT,
      bindingEpoch: 1,
      prUrl: h.prUrl,
      prNumber: 42,
      repoCwd: h.worktree,
      branch: 'bot/ship',
      until,
      initialState: {
        baseline: true,
        seenFailedChecks: [],
        seenCommentIds: [],
        seenReviewIds: [],
        seenThreadIds: [],
        attemptedChecks: {},
      },
    },
    { pollNow: false },
  );

  // Inject one failure in recordPrSignal -> lastGreenHead must NOT advance on disk or suppress retry.
  const origRecordPrSignal = h.service.recordPrSignal.bind(h.service);
  let failOnce = true;
  h.service.recordPrSignal = async (...args) => {
    if (args[0].kind === 'green' && failOnce) {
      failOnce = false;
      throw new Error('simulated disk failure');
    }
    return origRecordPrSignal(...args);
  };

  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  const watchAfterFailure = h.service
    .readRecord()
    .watches.find((w) => w.watchId === 'w_atomic_green');
  assert.equal(
    watchAfterFailure?.kind === 'pr' ? watchAfterFailure.pollerState?.lastGreenHead : undefined,
    undefined,
  );
  assert.equal(h.service.readRecord().inbox.filter((item) => item.source === 'pr').length, 0);

  // Next poll succeeds: lastGreenHead AND green inbox item commit together atomically.
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  const watchAfterSuccess = h.service
    .readRecord()
    .watches.find((w) => w.watchId === 'w_atomic_green');
  assert.equal(
    watchAfterSuccess?.kind === 'pr' ? watchAfterSuccess.pollerState?.lastGreenHead : undefined,
    'aaaa1111',
  );
  assert.equal(
    h.service
      .readRecord()
      .inbox.filter((item) => item.source === 'pr' && item.key?.includes(':green:')).length,
    1,
  );
});
