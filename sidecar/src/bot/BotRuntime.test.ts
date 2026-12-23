import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BotSnapshot, ProviderKind, ProviderStatus } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { droidexUserDataDir } from '../droidexPaths.js';
import { HistoryIndex } from '../history.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import type { ProviderProbe } from '../providers/providerProbes.js';
import type { ProviderResumeInput } from '../providers/session.js';
import type { DeliveryReconciliation } from '../sessionAutomationDelivery.js';
import type { AutomaticSessionLaunch, SessionCreateCommand } from '../SessionLifecycle.js';
import type { SessionManager } from '../SessionManager.js';
import { persistTestSummaries } from '../testing/historyPersistenceFixture.js';
import { createHarness, summary } from '../testing/sessionLifecycleHarness.js';
import {
  createSessionManagerTestContext,
  deferred,
  historicalSummary,
} from '../testing/sessionManagerTestContext.js';
import { botToolSet, startBotSessionMcp } from './botMcpServer.js';
import { BotRuntime, sessionManagerHomeHost, type BotHomeHost } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { fakeHost as quietHost, startAutomations, withoutContext } from './watchesTestSupport.js';

const catalog: ProviderStatus[] = [
  {
    provider: 'codex',
    readiness: 'unauthenticated',
    models: [{ id: 'gpt-x', displayName: 'GPT X', isCustom: false }],
  },
  {
    provider: 'claude',
    readiness: 'ready',
    defaultModelId: 'opus',
    models: [
      { id: 'sonnet', displayName: 'Sonnet', isCustom: false },
      { id: 'opus', displayName: 'Opus', isCustom: false, defaultReasoningEffort: 'high' },
    ],
  },
];

const droidOnly: ProviderStatus[] = [
  { ...catalog[0], readiness: 'unauthenticated' },
  { ...catalog[1], readiness: 'unauthenticated' },
  {
    provider: 'droid',
    readiness: 'ready',
    defaultModelId: 'glm-5',
    models: [{ id: 'glm-5', displayName: 'GLM 5', isCustom: false }],
  },
];

// One fresh, low reading per read, so a background wake is admitted.
const limits = {
  read: () =>
    Promise.resolve({
      harnesses: [
        {
          harness: 'claude',
          signed_in: true,
          windows: [{ used_pct: 5, resets_at: null, pool: null, observedAt: Date.now() - 1 }],
        } as unknown as HarnessLimitRow,
      ],
    }),
};

// Every store commit and every turn the host takes is progress the tests wait on.
const waiting: (() => void)[] = [];
function progressed(): void {
  for (const resume of waiting.splice(0)) resume();
}

async function until(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await new Promise<void>((resume) => waiting.push(resume));
  }
}

async function openService(t: TestContext, directory?: string) {
  const path = directory ?? (await mkdtemp(join(tmpdir(), 'droidex-bot-runtime-')));
  // Bot may still be saving how its last delivery ended, so a folder that fills again is retried.
  if (!directory) t.after(() => rm(path, { recursive: true, force: true, maxRetries: 5 }));
  // As at boot, a runtime given here hears every commit and keeps its timer on the next deadline.
  const wired: { runtime?: BotRuntime } = {};
  const service = await BotService.open(
    path,
    () => {
      wired.runtime?.committed();
      progressed();
    },
    limits,
  );
  return { path, service, wired };
}

interface Turn {
  appSessionId: string;
  prompt: string;
  deliveryId: string;
  end: () => void;
}

// Sessions as SessionManager would give them: each delivery is accepted and
// its turn runs until the test ends it.
function fakeHost(
  sessions = new Set<string>(),
  opened: (id: string) => void = () => undefined,
  providers = catalog,
) {
  const turns: Turn[] = [];
  const created: { command: SessionCreateCommand; id: string; launch: AutomaticSessionLaunch }[] =
    [];
  const resumed: string[] = [];
  let reconciliation: DeliveryReconciliation = 'unknown';
  const accept = (appSessionId: string, prompt: string, deliveryId: string) => {
    const settled = new Promise<void>((resolve) => {
      assert.match(prompt, /^<droidex>\nIt is \w+, \d+ \w+ \d{4} at \d\d:\d\d \(/);
      turns.push({ appSessionId, prompt: withoutContext(prompt), deliveryId, end: resolve });
    });
    progressed();
    return Promise.resolve<AutomationDeliveryReceipt>({ status: 'accepted', settled });
  };
  const host: BotHomeHost = {
    ...quietHost(progressed).host,
    loginStatus: ({ provider }) =>
      Promise.resolve(providers.find((status) => status.provider === provider)),
    catalog: () => Promise.resolve(providers),
    homeFolder: () => Promise.resolve('/bot-home'),
    knownFolders: () => Promise.resolve([]),
    exists: (id) => sessions.has(id),
    isResumable: (id) => sessions.has(id),
    isLive: (id) => sessions.has(id),
    isWorking: () => false,
    readLatest: () => Promise.resolve({}),
    readPage: () => Promise.resolve({ rows: [] }),
    create: (command, id, launch) => {
      created.push({ command, id, launch });
      sessions.add(id);
      opened(id);
      const first = launch.firstTurn;
      assert.ok(first?.deliveryId);
      first.dispatched(accept(id, first.prompt() ?? '', first.deliveryId));
      return Promise.resolve(true);
    },
    resume: (id) => {
      resumed.push(id);
      return Promise.resolve();
    },
    stop: () => Promise.resolve(),
    deliver: (id, prompt, _isCurrent, deliveryId) => accept(id, prompt, deliveryId),
    reconcile: () => Promise.resolve(reconciliation),
  };
  return {
    host,
    turns,
    created,
    resumed,
    reconcileAs: (value: DeliveryReconciliation) => {
      reconciliation = value;
    },
  };
}

/** Bot's runtime on this host, stopped with the test. */
function botRuntime(t: TestContext, service: BotService, host: BotHomeHost): BotRuntime {
  const runtime = new BotRuntime(service, host);
  t.after(() => {
    runtime.stop();
  });
  return runtime;
}

test('bot.open gives Home a segment on the first signed-in harness without a model turn, and the first message opens it', async (t) => {
  const { service } = await openService(t);
  // Opening a session serves it, as SessionManager's server start does.
  const { host, turns, created } = fakeHost(undefined, (id) => runtime.serve(id, 'home'));
  const runtime = botRuntime(t, service, host);

  const { home } = await runtime.open();
  assert.deepEqual(home.settings, {
    login: { provider: 'claude' },
    modelId: 'opus',
    reasoningEffort: 'high',
  });
  assert.ok(home.activeAppSessionId);
  assert.equal(created.length, 0);

  await runtime.send('Fix the auth test');
  await until(() => turns.length === 1);
  const [launch] = created;
  assert.equal(launch?.id, home.activeAppSessionId);
  assert.equal(launch.command.sessionPurpose, 'bot');
  assert.equal(launch.command.provider, 'claude');
  assert.equal(launch.launch.botTools, botToolSet('home'));
  assert.equal(turns[0]?.prompt, 'Fix the auth test');
  assert.equal(launch.launch.firstTurn?.deliveryId, turns[0].deliveryId);
  await until(() => service.snapshot().home.queued.length === 0);

  turns[0].end();
  await until(() => !service.snapshot().home.busy);
  // Reopening resumes the segment it already has, never a new one.
  const reopened = await runtime.open();
  assert.equal(reopened.home.activeAppSessionId, home.activeAppSessionId);
  assert.equal(created.length, 1);

  // A new personality reaches the live runtime once, ahead of the next message.
  await service.updateProfile(0, { personality: 'Direct' });
  await runtime.send('Status?');
  await until(() => turns.length === 2);
  // The notice is DROIDEX's, in its own block; the user's words after it stay theirs.
  assert.match(
    turns[1]?.prompt ?? '',
    /^<droidex>\nThe user changed your settings.*Your personality.*\nDirect\n<\/droidex>\n\nStatus\?$/s,
  );
  turns[1]?.end();
  await until(() => !service.snapshot().home.busy);
  await runtime.send('Thanks');
  await until(() => turns.length === 3);
  assert.equal(turns[2]?.prompt, 'Thanks');
  turns[2]?.end();
  await until(() => !service.snapshot().home.busy && service.snapshot().home.queued.length === 0);
});

test('with only Droid signed in, bot.open gives Home a Droid segment and the first message launches it', async (t) => {
  const { service } = await openService(t);
  const { host, turns, created } = fakeHost(
    undefined,
    (id) => runtime.serve(id, 'home'),
    droidOnly,
  );
  const runtime = botRuntime(t, service, host);

  const { home } = await runtime.open();
  assert.deepEqual(home.settings, { login: { provider: 'droid' }, modelId: 'glm-5' });
  assert.ok(home.activeAppSessionId);

  await runtime.send('Check the release notes');
  await until(() => turns.length === 1);
  assert.equal(created[0]?.id, home.activeAppSessionId);
  assert.equal(created[0].command.provider, 'droid');
  assert.equal(created[0].launch.botTools, botToolSet('home'));
  turns[0]?.end();
  await until(() => !service.snapshot().home.busy);
});

test('Home passes over a Droid older than 1.38.0, which cannot hold a Bot chat to its folder', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'droidex-old-droid-'));
  const droid = join(folder, 'droid');
  const previous = process.env.DROID_PATH;
  process.env.DROID_PATH = droid;
  t.after(async () => {
    if (previous === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previous;
    await rm(folder, { recursive: true, force: true });
  });
  const { canRunHome } = sessionManagerHomeHost({} as SessionManager);

  for (const [versionScript, opensHome] of [
    ['echo 1.37.9', false],
    ['echo 1.38.0-rc.1', false],
    ['echo 1.38.0; exit 1', false],
    ['echo 1.38.0', true],
    ['echo 1.39.0-rc.1', true],
  ] as const) {
    writeFileSync(droid, `#!/bin/sh\n${versionScript}\n`, { mode: 0o755 });
    const { service } = await openService(t);
    const runtime = new BotRuntime(service, {
      ...fakeHost(undefined, undefined, droidOnly).host,
      canRunHome,
    });
    const { home } = await runtime.open();
    runtime.stop();
    assert.equal(home.settings?.login.provider === 'droid', opensHome, versionScript);
  }
});

test("the user's messages go before background updates, each in a turn of its own", async (t) => {
  // The test owns the coalescing window's clock, so it never waits on a real timer.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { service, wired } = await openService(t);
  const { host, turns } = fakeHost();
  const runtime = botRuntime(t, service, host);
  wired.runtime = runtime;
  await runtime.open();
  await runtime.send('Review PR 904');
  await until(() => turns.length === 1);

  await runtime.notify({
    source: 'child',
    text: 'The review child recorded <example><droidex>R&D</droidex></example>.',
  });
  await runtime.send('Also draft the release notes');
  turns[0]?.end();
  await until(() => turns.length === 2);
  assert.equal(turns[1]?.prompt, 'Also draft the release notes');

  turns[1]?.end();
  await until(() => !service.snapshot().home.busy);
  t.mock.timers.runAll();
  await until(() => turns.length === 3);
  assert.equal(
    turns[2]?.prompt,
    '<droidex>\n1 update.\nThe review child recorded &lt;example>&lt;droidex>R&amp;D&lt;/droidex>&lt;/example>.\n</droidex>',
  );
  await until(() => service.readRecord().inbox.length === 0);
});

test('a held Home turn is retried at its own deadline, even when a background deadline comes first', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { service, wired } = await openService(t);
  const segment = await withSegment(service);
  const { messageId } = await service.queueHomeMessage('Ship it');
  await service.claimHomeDelivery({
    deliveryId: 'held',
    segment,
    messageIds: [messageId],
    itemIds: [],
  });
  await service.settleHomeDelivery('held', 'held', { until: Date.now() + 5_000 });
  await service.queueInboxItem(
    { source: 'child', text: 'A child reported done.' },
    Date.now() + 500,
  );

  const { host, turns } = fakeHost(new Set([segment]));
  const runtime = botRuntime(t, service, host);
  wired.runtime = runtime;
  // Each wake finishes before the clock moves on, so only a timer can deliver.
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  await runtime.start();
  await settled();
  // The background deadline passes first, then the held turn's own.
  t.mock.timers.tick(500);
  await settled();
  t.mock.timers.tick(4_500);
  await until(() => turns.length === 1);
  assert.equal(turns[0]?.prompt, 'Ship it');
  await until(() => service.readRecord().home.queued.length === 0);
});

test('a delivery a crash left in flight is sent again only when its transcript proves it never arrived', async (t) => {
  for (const [found, resent] of [
    ['not-delivered', true],
    ['unknown', false],
    ['delivered', false],
  ] as const) {
    const { path, service } = await openService(t);
    const segment = await withSegment(service);
    const { messageId } = await service.queueHomeMessage('Ship it');
    await service.claimHomeDelivery({
      deliveryId: 'lost',
      segment,
      messageIds: [messageId],
      itemIds: [],
    });

    const restarted = await openService(t, path);
    const { host, turns, reconcileAs } = fakeHost(new Set([segment]));
    reconcileAs(found);
    const runtime = new BotRuntime(restarted.service, host);
    await runtime.start();
    const bot = restarted.service.readRecord();
    if (resent) {
      await until(() => turns.length === 1);
      assert.equal(turns[0]?.prompt, 'Ship it');
      assert.notEqual(turns[0]?.deliveryId, 'lost');
      await until(() => restarted.service.readRecord().home.queued.length === 0);
    } else {
      assert.deepEqual(turns, []);
      assert.deepEqual(bot.home.queued, []);
      // A message that may not have arrived is kept for the user to check, never credited.
      assert.deepEqual(
        bot.conversation.flatMap((message) => (message.kind === 'user' ? [message.delivery] : [])),
        [found],
      );
      assert.equal(bot.lastUserMessageId, found === 'delivered' ? messageId : undefined);
    }
    runtime.stop();
  }
});

/** Home as an earlier run opened it, in its folder. */
async function withSegment(service: BotService, segment = 'home-1'): Promise<string> {
  await service.startHomeSegment(
    {
      appSessionId: segment,
      login: { provider: 'claude' },
      botTools: botToolSet('home'),
      startedAt: 1,
    },
    { login: { provider: 'claude' }, modelId: 'opus' },
  );
  await service.placeHome('/bot-home');
  return segment;
}

test('a user message sent while a background wake waits on quota goes first, and brings what the quota holds', async (t) => {
  for (const outcome of ['admitted', 'at-line'] as const) {
    const { service } = await openService(t);
    const segment = await withSegment(service);
    await service.queueInboxItem({ source: 'child', text: 'The child finished.' }, 0);
    let answer: (value: string) => void = () => undefined;
    const admit = t.mock.method(service, 'admit', () =>
      admit.mock.callCount() === 0
        ? new Promise((resolve) => {
            answer = resolve;
            progressed();
          })
        : Promise.resolve('admitted'),
    );
    const { host, turns } = fakeHost(new Set([segment]));
    const runtime = new BotRuntime(service, host);
    await runtime.start();
    await until(() => admit.mock.callCount() === 1);
    await runtime.send('Stop that and fix the build');
    answer(outcome);

    await until(() => turns.length === 1);
    await until(() => service.readRecord().home.queued.length === 0);
    if (outcome === 'at-line') {
      // No turn of its own can bring the update, so this one does.
      assert.match(turns[0]?.prompt ?? '', /The child finished\.[^]*Stop that and fix the build$/);
      assert.equal(service.readRecord().inbox.length, 0);
    } else {
      assert.equal(turns[0]?.prompt, 'Stop that and fix the build');
      turns[0]?.end();
      await until(() => turns.length === 2);
      assert.match(turns[1]?.prompt ?? '', /The child finished\./);
      await until(() => service.readRecord().inbox.length === 0);
    }
    runtime.stop();
  }
});

test('a pause after a background wake was admitted starts no turn, and the user still reaches Home', async (t) => {
  for (const pausedAt of ['claim', 'hand-over'] as const) {
    const { service } = await openService(t);
    const segment = await withSegment(service);
    await service.queueInboxItem({ source: 'child', text: 'The child finished.' }, 0);
    const { host, turns } = fakeHost(new Set([segment]));
    const accept = host.deliver;
    let refused = false;
    t.mock.method(host, 'deliver', async (...args: Parameters<BotHomeHost['deliver']>) => {
      if (pausedAt === 'hand-over') await service.setPaused(true);
      if (args[2]()) return accept(...args);
      refused = true;
      return { status: 'cancelled' };
    });
    t.mock.method(service, 'admit', async () => {
      if (pausedAt === 'claim') await service.setPaused(true);
      return 'admitted';
    });
    const runtime = new BotRuntime(service, host);
    await runtime.start();
    await until(() => service.readRecord().paused && !service.readRecord().delivery);
    await runtime.send('Status?');
    await until(() => turns.length === 1);
    assert.equal(turns[0]?.prompt, 'Status?');
    assert.equal(refused, pausedAt === 'hand-over');
    await until(() => service.readRecord().home.queued.length === 0);
    assert.equal(service.readRecord().inbox.length, 1);
    runtime.stop();
  }
});

test('a Home launch that fails before its first turn leaves Home free, and the next message opens it', async (t) => {
  const { service } = await openService(t);
  const { host, turns, created } = fakeHost();
  const homeFolder = t.mock.method(host, 'homeFolder', () =>
    Promise.reject(new Error('disk full')),
  );
  t.mock.method(console, 'error', () => undefined);
  const runtime = botRuntime(t, service, host);
  await runtime.open();
  await runtime.send('Fix the auth test');
  await until(() => service.readRecord().holds.all !== undefined);
  const held = service.readRecord();
  assert.equal(held.delivery, undefined);
  assert.equal(held.home.busy, false);
  assert.equal(created.length, 0);

  homeFolder.mock.restore();
  await runtime.send('And the lint error');
  await until(() => turns.length === 1);
  assert.equal(turns[0]?.prompt, 'Fix the auth test\n\nAnd the lint error');
  await until(() => service.readRecord().home.queued.length === 0);
});

test("a new name moves Home's files to a folder of that name once its turn ends, and the next message opens a fresh Home there", async (t) => {
  const { service } = await openService(t);
  const { host, turns, created } = fakeHost();
  const { homeFolder } = sessionManagerHomeHost({} as SessionManager);
  startAutomations(t);
  const runtime = botRuntime(t, service, { ...host, homeFolder });
  await runtime.open();
  await runtime.send('Draft the notes');
  await until(() => turns.length === 1);
  const old = created[0]?.command.cwd ?? '';
  assert.equal(basename(old), 'bot');
  writeFileSync(join(old, 'notes.md'), 'A draft');

  await runtime.updateProfile(0, { name: 'My Scout' });
  assert.equal(service.readRecord().homeFolder, old);
  turns[0]?.end();
  const folder = join(dirname(old), 'my-scout');
  await until(() => service.readRecord().homeFolder === folder);
  assert.equal(readFileSync(join(folder, 'notes.md'), 'utf8'), 'A draft');
  assert.equal(existsSync(old), false);

  await runtime.send('Go on');
  await until(() => turns.length === 2);
  assert.equal(created[1]?.command.cwd, folder);
  assert.notEqual(created[1].id, created[0]?.id);
  assert.match(turns[1]?.prompt ?? '', /Draft the notes[\s\S]*Go on$/);
  await until(() => service.readRecord().home.queued.length === 0);
});

test('a hand-over whose arrival cannot be confirmed is kept and never resent', async (t) => {
  const { service } = await openService(t);
  const segment = await withSegment(service);
  const { host, turns, reconcileAs } = fakeHost(new Set([segment]));
  const deliver = host.deliver;
  t.mock.method(host, 'deliver', (...args: Parameters<BotHomeHost['deliver']>) =>
    args[1].endsWith('Deploy the fix') || args[1].includes('The deploy child reported done.')
      ? Promise.resolve({ status: 'unknown', error: 'runtime exited' })
      : deliver(...args),
  );
  reconcileAs('unknown');
  const runtime = botRuntime(t, service, host);
  await service.queueInboxItem({ source: 'child', text: 'The deploy child reported done.' }, 0);
  await runtime.start();
  await until(() => service.readRecord().unconfirmedItems.length === 1);
  assert.deepEqual(service.readRecord().inbox, []);

  await runtime.send('Deploy the fix');
  await until(() =>
    service
      .readRecord()
      .conversation.some((sent) => sent.kind === 'user' && sent.delivery === 'unknown'),
  );
  const bot = service.readRecord();
  assert.deepEqual(bot.home.queued, []);
  assert.equal(bot.home.busy, false);
  assert.equal(bot.lastUserMessageId, undefined);

  await runtime.send('Status?');
  await until(() => turns.length === 1);
  assert.equal(turns[0]?.prompt, 'Status?');
  await until(() => service.readRecord().home.queued.length === 0);
});

test('a Home transcript kept without its display summary still decides whether a delivery arrived', async (t) => {
  const h = createSessionManagerTestContext();
  const index = new HistoryIndex();
  t.after(async () => {
    await h.dispose();
    index.close();
  });
  t.mock.method(h.history, 'summaryPatchesAndHidden', () => index.summaryPatchesAndHidden());
  const sessions = join(h.home, '.factory', 'sessions');
  mkdirSync(sessions, { recursive: true });
  // A Home segment whose runtime wrote the prompt row but never finished the turn.
  writeFileSync(
    join(sessions, 'home-provider.jsonl'),
    `${JSON.stringify({ type: 'session_start', id: 'home-provider', title: 'Home', cwd: '/tmp' })}\n` +
      `${JSON.stringify({ type: 'message', id: 'u1', deliveryId: 'sent', message: { role: 'user', content: [{ type: 'text', text: 'Ship it' }] } })}\n`,
  );
  const bot = { sessionPurpose: 'bot' as const, botTools: botToolSet('home') };
  persistTestSummaries([
    { ...historicalSummary('home', 'home-provider'), ...bot },
    // Compacted from that transcript into one that is gone: the delivery may have been in it.
    {
      ...historicalSummary('home-compacted', 'home-gone'),
      ...bot,
      compactedFromProviderSessionIds: ['home-provider'],
    },
    // Its app id was also its first provider id, and that transcript is gone.
    {
      ...historicalSummary('home-reused', 'home-provider'),
      ...bot,
      compactedFromProviderSessionIds: ['home-reused'],
    },
  ]);
  await h.whenSessionHistoryReady();
  assert.equal(h.manager.sessionSummary('home'), undefined);

  const host = sessionManagerHomeHost(h.manager);
  assert.equal(host.exists('home'), true);
  assert.equal(host.isResumable('home'), false);
  // An unreadable Droid record says nothing about a chat on another harness.
  mkdirSync(droidexUserDataDir(), { recursive: true });
  writeFileSync(join(droidexUserDataDir(), 'droid-deliveries'), 'not a folder');
  assert.equal(await host.reconcile('home', 'sent', 'claude'), 'unknown');
  assert.equal(await host.reconcile('home', 'other', 'claude'), 'not-delivered');
  assert.equal(await host.reconcile('never-created', 'sent', 'claude'), 'not-delivered');
  assert.equal(await host.reconcile('home-compacted', 'other', 'claude'), 'unknown');
  assert.equal(await host.reconcile('home-reused', 'other', 'claude'), 'unknown');
});

test('only the active Home segment opens, and it opens with what the user set in Customize', async (t) => {
  const { service } = await openService(t);
  const { host } = fakeHost();
  const runtime = new BotRuntime(service, host);
  await service.startHomeSegment(
    {
      appSessionId: 'home-active',
      login: { provider: 'codex' },
      botTools: botToolSet('home'),
      startedAt: 1,
    },
    { login: { provider: 'codex' }, modelId: 'gpt-x' },
  );
  await service.updateProfile(0, { name: 'Scout' });
  await service.updateInstructions(0, 'Keep pull requests small.');

  const segment = (id: string) =>
    summary(id, id, { provider: 'codex', sessionPurpose: 'bot', botTools: botToolSet('home') });
  const opened: ProviderResumeInput[] = [];
  const h = createHarness([segment('home-old'), segment('home-active')], undefined, {
    startLocalMcpServers: (ref, kind) =>
      startBotSessionMcp(
        ref,
        kind,
        () => Promise.resolve({ servers: [], configs: [] }),
        (id, role) => runtime.serve(id, role),
      ),
  });
  h.setProvider({
    kind: 'codex',
    create: () => Promise.reject(new Error('unexpected create')),
    resume: (_id, input) => {
      opened.push(input);
      return Promise.reject(new Error('stopped after open'));
    },
    fork: () => Promise.reject(new Error('unexpected fork')),
    readUsage: () => Promise.reject(new Error('unexpected usage read')),
  });

  await h.lifecycle.resume('home-old');
  assert.equal(opened.length, 0);
  assert.ok(
    h.events.some((event) => event.type === 'error' && /no longer active/.test(event.message)),
  );

  await h.lifecycle.resume('home-active');
  assert.equal(opened.length, 1);
  assert.equal(opened[0]?.botTools, botToolSet('home'));
  assert.match(opened[0]?.systemPromptAppend ?? '', /Your name is Scout\./);
  assert.match(opened[0]?.systemPromptAppend ?? '', /Keep pull requests small\./);
});

test('a Home moved to another harness opens idle and takes the next message as its first turn', async (t) => {
  const { service } = await openService(t);
  const h = createHarness([], undefined, {
    startLocalMcpServers: (ref, kind) =>
      startBotSessionMcp(
        ref,
        kind,
        () => Promise.resolve({ servers: [], configs: [] }),
        (id, role) => runtime.serve(id, role),
      ),
  });
  const real = sessionManagerHomeHost({
    whenSessionsKnown: () => Promise.resolve(),
    whenHarnessChecked: () => Promise.resolve(),
    chatProviderCatalog: () =>
      Promise.resolve(
        catalog.map((status) => ({
          ...status,
          readiness: 'ready',
          accountLabel: 'you@example.com',
        })),
      ),
    botChats: { reserve: () => () => undefined },
    sessionSummary: (id: string) => h.registry.resolveSummary(id),
    setChatModel: () => Promise.resolve(true),
    registry: h.registry,
    lifecycle: h.lifecycle,
    childSessions: { hasUnsettledChildren: () => false },
  } as unknown as SessionManager);
  const receipts: AutomationDeliveryReceipt[] = [];
  const runtime = new BotRuntime(service, {
    ...real,
    canRunHome: () => Promise.resolve(true),
    homeFolder: () => Promise.resolve('/tmp'),
    knownFolders: () => Promise.resolve([]),
    deliver: async (...delivery) => {
      const receipt = await real.deliver(...delivery);
      receipts.push(receipt);
      progressed();
      return receipt;
    },
  });
  t.after(async () => {
    runtime.stop();
    await h.lifecycle.closeAll();
  });

  await runtime.open();
  await runtime.updateHomeSettings({
    requestId: 'move',
    expectedGeneration: 0,
    expectedRevision: 0,
    changes: { login: { provider: 'claude' } },
  });
  await until(() => service.readRecord().home.request?.fields.login?.state === 'applied');
  const opened = h.events.find((event) => event.type === 'session.created');
  assert.ok(opened);
  assert.equal(opened.session.appSessionId, service.readRecord().home.activeAppSessionId);
  assert.equal(opened.session.sessionPurpose, 'bot');
  assert.equal(opened.session.streaming, false);

  await runtime.send('Carry on');
  await until(() => receipts.length === 1);
  assert.equal(receipts[0]?.status, 'accepted');
  await until(() => {
    const { conversation, home } = service.readRecord();
    return (
      !home.busy &&
      conversation.some((sent) => sent.kind === 'user' && sent.delivery === 'delivered')
    );
  });
  assert.equal(
    h.events.some((event) => event.type === 'error'),
    false,
  );
});

for (const claude of ['ready', 'unauthenticated'] as const) {
  test(`bot.open right after launch waits for the sign-in checks and passes over a signed-out Droid (Claude Code ${claude})`, async (t) => {
    const answered = deferred();
    const probe = (provider: 'claude' | 'codex', readiness: ProviderStatus['readiness']) =>
      [
        provider,
        async () => {
          await answered.promise;
          return {
            ...catalog.find((item) => item.provider === provider),
            provider,
            readiness,
            ...(readiness === 'ready' && { accountLabel: 'you@example.com' }),
          };
        },
      ] as [ProviderKind, ProviderProbe];
    const h = createSessionManagerTestContext({
      providerProbes: new Map([probe('claude', claude), probe('codex', 'unauthenticated')]),
    });
    t.after(() => h.dispose());
    // A Droid sign-out leaves its key file behind.
    mkdirSync(join(h.home, '.factory'), { recursive: true });
    writeFileSync(join(h.home, '.factory', 'auth.v2.key'), 'key');
    await h.handle({ type: 'connect' });

    const { service } = await openService(t);
    const host = { ...sessionManagerHomeHost(h.manager), canRunHome: () => Promise.resolve(true) };
    const runtime = botRuntime(t, service, host);
    const opened = runtime.open();
    setImmediate(answered.resolve);
    const { home } = await opened;
    assert.equal(home.settings?.login.provider, claude === 'ready' ? 'claude' : undefined);
  });
}

test('a tracked first prompt withdrawn before its turn leaves the chat ready for the next delivery', async (t) => {
  const h = createSessionManagerTestContext();
  t.after(() => h.dispose());
  const command: SessionCreateCommand = {
    type: 'session.create',
    clientRef: 'first',
    title: 'First',
    goal: '',
    cwd: h.home,
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    autonomy: 'low',
  };
  const first: { receipt?: Promise<AutomationDeliveryReceipt> } = {};
  await h.manager.lifecycle.createAutomatic(command, 'withdrawn', {
    firstTurn: {
      prompt: () => 'Never sent',
      isCurrent: () => false,
      deliveryId: 'withdrawn-1',
      dispatched: (receipt) => {
        first.receipt = receipt;
      },
    },
  });
  assert.equal((await first.receipt)?.status, 'cancelled');
  await h.waitForIdle();
  const next = await h.deliverScheduledMessage('withdrawn', 'Start here', () => true);
  assert.equal(next.status, 'accepted');
  if (next.status === 'accepted') await next.settled;

  // A chat the user opened with nothing to say still waits for the user.
  await h.manager.lifecycle.create({ ...command, clientRef: 'unspoken' }, undefined, 'unspoken');
  const unasked = await h.deliverScheduledMessage('unspoken', 'Check CI', () => true);
  assert.deepEqual(unasked, { status: 'busy', retryOn: 'target' });
});

test('with nothing signed in, bot.open keeps no login and shows none connected, then picks up each one the user signs in to', async (t) => {
  // As their CLIs answer: signed out they still start and list models, but name no account.
  const signedIn = new Set<ProviderKind>();
  const answer = (provider: 'claude' | 'codex') =>
    Promise.resolve<ProviderStatus>({
      provider,
      readiness: 'ready',
      models: catalog.find((item) => item.provider === provider)?.models ?? [],
      ...(signedIn.has(provider) && { accountLabel: 'you@example.com' }),
    });
  const h = createSessionManagerTestContext({
    providerProbes: new Map<ProviderKind, ProviderProbe>([
      ['claude', () => answer('claude')],
      ['codex', () => answer('codex')],
    ]),
  });
  t.after(() => h.dispose());
  const { service } = await openService(t);
  const host = { ...sessionManagerHomeHost(h.manager), canRunHome: () => Promise.resolve(true) };
  const runtime = botRuntime(t, service, host);

  const connected = ({ customize }: BotSnapshot) =>
    customize.flatMap(({ provider, logins }) =>
      logins.some((item) => item.connected) ? [provider] : [],
    );
  const signedOut = await runtime.open();
  assert.equal(signedOut.home.settings, undefined);
  assert.equal(signedOut.home.activeAppSessionId, undefined);
  assert.deepEqual(connected(signedOut), []);

  // An account the user turned off is passed over, and Home's own cannot be turned off under it.
  const turnOff = (provider: ProviderKind) => {
    const { revision, ...rest } = service.snapshot().delegation;
    const logins = [{ login: { provider }, enabled: false }];
    return service.updateDelegation(revision, { ...rest, logins });
  };
  signedIn.add('claude');
  await turnOff('claude');
  assert.equal((await runtime.open()).home.settings, undefined);
  await turnOff('codex');
  const { home } = await runtime.open();
  assert.equal(home.settings?.login.provider, 'claude');
  await assert.rejects(turnOff('claude'), /Move Home to another one/);

  // Home has its harness now, and one signed in to later still becomes available to Bot.
  signedIn.add('codex');
  assert.deepEqual(connected(await runtime.open()).sort(), ['claude', 'codex']);
});

test('Home stays closed while its account is signed out, and keeps the message until it is back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { service, wired } = await openService(t);
  const { host, turns, resumed } = fakeHost();
  const runtime = botRuntime(t, service, host);
  wired.runtime = runtime;
  const { home } = await runtime.open();
  await runtime.send('Review PR 904');
  await until(() => turns.length === 1);
  turns[0]?.end();
  await until(() => !service.snapshot().home.busy);

  // DROIDEX restarts after the user signed out of the harness.
  t.mock.method(host, 'isLive', () => false);
  const signedOut = t.mock.method(host, 'loginStatus', () =>
    Promise.resolve({ readiness: 'unauthenticated', models: [] }),
  );
  await runtime.open();
  assert.deepEqual(resumed, []);
  await runtime.send('Status?');
  await until(() => service.readRecord().holds.all !== undefined);
  assert.equal(turns.length, 1);
  assert.equal(service.snapshot().home.queued.length, 1);

  signedOut.mock.restore();
  await runtime.open();
  assert.deepEqual(resumed, [home.activeAppSessionId]);
  t.mock.timers.runAll();
  await until(() => turns.length === 2);
  assert.equal(turns[1]?.prompt, 'Status?');
});
