import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { PrAutoFixService } from '../pullRequests/PrAutoFixService.js';
import { PrAutoFixStore } from '../pullRequests/prAutoFixStore.js';
import { botToolSet } from './botMcpServer.js';
import { BotRuntime, type BotHomeHost } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { nextBotDeadline } from './botTimers.js';

const execFileAsync = promisify(execFile);

const WRITER_CHAT = '11111111-1111-4111-8111-111111111111';
const READER_CHAT = '22222222-2222-4222-8222-222222222222';
const WRITER_TWO = '33333333-3333-4333-8333-333333333333';

async function makeGitRepo(
  t: TestContext,
  branch: string,
): Promise<{ repo: string; worktree: string }> {
  const raw = await mkdtemp(join(tmpdir(), 'bot-watch-repo-'));
  const repo = await realpath(raw);
  t.after(() => rm(repo, { recursive: true, force: true }));
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.email', 'bot@example.com'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.name', 'Bot'], { cwd: repo });
  await writeFile(join(repo, 'README.md'), 'hello\n');
  await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repo });
  await execFileAsync('git', ['remote', 'add', 'origin', 'https://github.com/o/r.git'], {
    cwd: repo,
  });
  const worktree = join(repo, '.bot-wt');
  await execFileAsync('git', ['worktree', 'add', '-b', branch, worktree], { cwd: repo });
  return { repo, worktree };
}

function createWaiter() {
  const waiting: Array<() => void> = [];
  const progressed = () => {
    for (const resume of waiting.splice(0)) resume();
  };
  const waitFor = async (condition: () => boolean) => {
    while (!condition()) {
      await new Promise<void>((resume) => {
        waiting.push(resume);
      });
    }
  };
  return { progressed, waitFor };
}

function fakeHost(progressed: () => void) {
  const delivered: Array<{ id: string; prompt: string; deliveryId: string }> = [];
  const exists = new Set<string>();
  const live = new Set<string>();
  const host: BotHomeHost = {
    whenSessionsKnown: async () => undefined,
    catalog: async () => [
      {
        provider: 'codex',
        readiness: 'ready',
        defaultModelId: 'gpt-5',
        models: [{ id: 'gpt-5', displayName: 'GPT-5', defaultReasoningEffort: 'medium' }],
      } as never,
    ],
    canRunHome: async () => true,
    homeFolder: async () => tmpdir(),
    reserve: () => () => undefined,
    exists: (id) => exists.has(id),
    isLive: (id) => live.has(id),
    create: async (_cmd, id, launch) => {
      exists.add(id);
      live.add(id);
      if (launch.firstTurn) {
        const prompt = launch.firstTurn.prompt() ?? '';
        delivered.push({ id, prompt, deliveryId: launch.firstTurn.deliveryId ?? '' });
        progressed();
        launch.firstTurn.dispatched(
          Promise.resolve<AutomationDeliveryReceipt>({
            status: 'accepted',
            settled: Promise.resolve(),
          }),
        );
      }
      return true;
    },
    resume: async (id) => {
      live.add(id);
    },
    stop: async (id) => {
      live.delete(id);
    },
    interrupt: async () => undefined,
    deliver: async (id, prompt, isCurrent, deliveryId) => {
      if (!isCurrent()) return { status: 'cancelled' };
      delivered.push({ id, prompt, deliveryId });
      progressed();
      return { status: 'accepted', settled: Promise.resolve() };
    },
    reconcile: async () => 'not-delivered',
  };
  return { host, delivered, exists, live };
}

async function setupHarness(t: TestContext, branch = 'bot/ship') {
  const dir = await mkdtemp(join(tmpdir(), 'bot-watch-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { repo, worktree } = await makeGitRepo(t, branch);
  const botSessions = new Set<string>([WRITER_CHAT, READER_CHAT, WRITER_TWO]);
  const { progressed, waitFor } = createWaiter();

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
    headRefName: branch,
    reviewDecision: 'APPROVED',
    statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  };
  let checksReply: () => string = () =>
    JSON.stringify([{ name: 'ci', state: 'SUCCESS', bucket: 'pass' }]);

  const prAutoFix = new PrAutoFixService(
    new PrAutoFixStore(dir),
    {
      cwd: () => repo,
      isBotSession: (id) => botSessions.has(id),
      emit: () => undefined,
      canRunOutsideWatch: () => true,
      deliver: async () => assert.fail('Ordinary delivery must not run for Bot PR watch'),
    },
    async (args) => {
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(view);
      if (args[0] === 'pr' && args[1] === 'checks') return checksReply();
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
    },
  );
  t.after(() => prAutoFix.close());

  const limits = {
    read: () =>
      Promise.resolve({
        harnesses: [
          {
            harness: 'codex',
            signed_in: true,
            windows: [{ used_pct: 5, resets_at: null, pool: null, observedAt: Date.now() - 1 }],
          },
        ],
      }),
  };
  const holder: { runtime?: BotRuntime } = {};
  const service = await BotService.open(
    dir,
    () => {
      holder.runtime?.committed();
      progressed();
    },
    limits as never,
  );
  const { revision, ...delegation } = service.readRecord().delegation;
  await service.updateDelegation(revision, {
    ...delegation,
    workspaces: [repo],
    logins: [{ login: { provider: 'codex' }, enabled: true }],
  });
  const f = fakeHost(progressed);
  const runtime = new BotRuntime(service, f.host, undefined, undefined, prAutoFix);
  holder.runtime = runtime;
  t.after(() => {
    runtime.stop();
  });
  await runtime.start();
  await runtime.open();
  const homeId = service.readRecord().home.activeAppSessionId!;
  botSessions.add(homeId);
  await service.createCommitment(
    { actionId: 'c_act', fingerprint: 'c_fp' },
    {
      commitmentId: 'c_1',
      title: 'Ship PR',
      goal: 'Land PR #42',
      scope: 'repo',
      sourceMessageId: 'm1',
      status: 'running',
      preview: 'Running',
      criteria: [{ id: 'k1', text: 'Green CI', evidence: 'ci', state: 'missing' }],
      outputs: [],
      changedAt: 1,
      createdAt: 1,
    },
  );
  const { stdout: headSha } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repo });
  const reserveChild = async (
    chat: string,
    kind: 'implement' | 'investigate',
    childBranch: string,
    commitmentId = 'c_1',
  ) => {
    await service.reserveChild(
      { actionId: `start:${chat}`, fingerprint: `fp:${chat}` },
      {
        appSessionId: chat,
        commitmentId,
        kind,
        title: chat,
        workspaceGrant: repo,
        policyRevision: service.readRecord().delegation.revision,
        depth: 'standard',
        brief: 'Work',
        doneWhen: 'Done',
        route: 'auto',
        manifest: botToolSet(kind === 'implement' ? 'writer' : 'reader'),
        settings: { login: { provider: 'codex' }, modelId: 'gpt-5', reasoningEffort: 'medium' },
        workspace: { root: repo, cwd: worktree, branch: childBranch, baseCommit: headSha.trim() },
        epoch: 1,
        prompt: 'Work',
      },
      () => undefined,
    );
    f.exists.add(chat);
    f.live.add(chat);
  };

  const served = runtime.serve(homeId, 'home');
  return {
    dir,
    repo,
    worktree,
    prUrl,
    view,
    setChecksReply: (fn: () => string) => {
      checksReply = fn;
    },
    prAutoFix,
    service,
    runtime,
    homeId,
    served,
    host: f,
    reserveChild,
    waitFor,
    progressed,
  };
}

test('pr_status enforces strict green semantics, watch_set enforces binding & single writer/owner, and watch_cancel / chat_stop unregister', async (t) => {
  const h = await setupHarness(t);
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

  // pr_status returns green = false when required checks are empty, and true when required checks pass.
  h.setChecksReply(() => {
    throw Object.assign(new Error('empty'), { code: 1, stderr: 'no checks reported' });
  });
  const emptyStatus = (await prStatusHandler({ pr: h.prUrl })) as {
    checks: { status: string; green: boolean };
  };
  assert.equal(emptyStatus.checks.status, 'empty');
  assert.equal(emptyStatus.checks.green, false);

  h.setChecksReply(() => JSON.stringify([{ name: 'ci', state: 'SUCCESS', bucket: 'pass' }]));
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

  // Valid PR watch succeeds and registers on PrAutoFixService.
  const created = (await watchSetHandler({
    commitmentId: 'c_1',
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until,
    reason: 'watch CI',
  })) as { watchId: string };
  assert.equal(h.prAutoFix.watching(h.prUrl), true);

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
  assert.equal(h.prAutoFix.watching(h.prUrl), false);

  // Re-create watch and verify chat_stop ends and unregisters it.
  await watchSetHandler({
    commitmentId: 'c_1',
    kind: 'pr',
    pr: h.prUrl,
    chat: WRITER_CHAT,
    until,
    reason: 'watch again',
  });
  assert.equal(h.prAutoFix.watching(h.prUrl), true);
  await h.service.cancelChild(WRITER_CHAT);
  assert.equal(h.prAutoFix.watching(h.prUrl), false);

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

test('paused PR fix delivery is held while commitment is paused and flushed once on resume', async (t) => {
  const h = await setupHarness(t);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');

  h.view.statusCheckRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
  h.setChecksReply(() => {
    throw Object.assign(new Error('fail'), {
      code: 1,
      stdout: JSON.stringify([{ name: 'ci', state: 'FAILURE', bucket: 'fail' }]),
    });
  });

  const commitment = h.service.readRecord().commitments[0];
  await h.service.saveCommitment(commitment.revision, { ...commitment, status: 'paused' });

  const until = Date.now() + 60_000;
  await h.service.createWatch({
    watchId: 'w_paused',
    kind: 'pr',
    commitmentId: 'c_1',
    pr: h.prUrl,
    prNumber: 42,
    repo: 'github.com/o/r',
    chat: WRITER_CHAT,
    bindingEpoch: 1,
    branch: 'bot/ship',
    until,
    reason: 'fix CI',
    state: 'active',
    createdAt: Date.now(),
    emittedSignals: [],
  });
  h.prAutoFix.registerBotWatch(
    {
      watchId: 'w_paused',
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

  // Poll while paused: no delivery reaches WRITER_CHAT, pendingDelivery is saved on the watch.
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 0);
  const pausedWatch = h.service.readRecord().watches[0];
  assert.equal(pausedWatch.kind === 'pr' && pausedWatch.pendingDelivery !== undefined, true);

  // Resume commitment -> held delivery flushes once to WRITER_CHAT and clears pendingDelivery.
  const latest = h.service.readRecord().commitments[0];
  await h.service.saveCommitment(latest.revision, { ...latest, status: 'running' });
  await h.waitFor(
    () =>
      h.host.delivered.filter((d) => d.id === WRITER_CHAT).length === 1 &&
      h.service.readRecord().watches[0].kind === 'pr' &&
      (h.service.readRecord().watches[0] as { pendingDelivery?: unknown }).pendingDelivery ===
        undefined,
  );
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 1);

  // Next poll at same head does NOT double-send the already-accepted failure.
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  assert.equal(h.host.delivered.filter((d) => d.id === WRITER_CHAT).length, 1);
  h.runtime.stop();
});

test('time watch fires once at its deadline with a fake clock and leaves zero idle wakes', async (t) => {
  const h = await setupHarness(t);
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

  // Before deadline: nothing fires.
  t.mock.timers.tick(4_999);
  await new Promise(setImmediate);
  assert.equal(h.host.delivered.length, 0);

  // At deadline: fires once and delivers timer update to Home.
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

  // After firing: no further deadline and zero idle wakes even after advancing time far ahead.
  assert.equal(nextBotDeadline(h.service.readRecord()), undefined);
  t.mock.timers.tick(600_000);
  await new Promise(setImmediate);
  assert.equal(h.host.delivered.length, 1);
  h.runtime.stop();
});

test('PR signals reach Home inbox and deduplicate across sidecar restart by (pr, head, kind, bindingEpoch, sourceRevision)', async (t) => {
  const h = await setupHarness(t);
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

  // First poll emits green + ready-to-merge into Bot store.
  await h.prAutoFix.checkBotWatch(WRITER_CHAT);
  await h.waitFor(() => h.service.readRecord().inbox.filter((i) => i.source === 'pr').length === 2);

  // Simulate sidecar restart: stop old runtime, open a fresh BotService + BotRuntime on the same store.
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
