import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ProviderStatus } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import type { ProviderResumeInput } from '../providers/session.js';
import type { DeliveryReconciliation } from '../sessionAutomationDelivery.js';
import type { AutomaticSessionLaunch, SessionCreateCommand } from '../SessionLifecycle.js';
import { createHarness, summary } from '../testing/sessionLifecycleHarness.js';
import { botToolSet, startBotSessionMcp } from './botMcpServer.js';
import { BotRuntime, type BotHomeHost } from './BotRuntime.js';
import { BotService } from './BotService.js';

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
  if (!directory) t.after(() => rm(path, { recursive: true, force: true }));
  return { path, service: await BotService.open(path, progressed, limits) };
}

interface Turn {
  appSessionId: string;
  prompt: string;
  deliveryId: string;
  end: () => void;
}

// Sessions as SessionManager would give them: each delivery is accepted and
// its turn runs until the test ends it.
function fakeHost(sessions = new Set<string>(), opened: (id: string) => void = () => undefined) {
  const turns: Turn[] = [];
  const created: { command: SessionCreateCommand; id: string; launch: AutomaticSessionLaunch }[] =
    [];
  const resumed: string[] = [];
  let reconciliation: DeliveryReconciliation = 'unknown';
  const accept = (appSessionId: string, prompt: string, deliveryId: string) => {
    const settled = new Promise<void>((resolve) => {
      turns.push({ appSessionId, prompt, deliveryId, end: resolve });
    });
    progressed();
    return Promise.resolve<AutomationDeliveryReceipt>({ status: 'accepted', settled });
  };
  const host: BotHomeHost = {
    whenSessionsKnown: () => Promise.resolve(),
    catalog: () => Promise.resolve(catalog),
    homeFolder: () => Promise.resolve('/bot-home'),
    reserve: () => () => undefined,
    exists: (id) => sessions.has(id),
    isLive: (id) => sessions.has(id),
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

test('bot.open gives Home a segment on the first signed-in harness without a model turn, and the first message opens it', async (t) => {
  const { service } = await openService(t);
  // Opening a session serves it, as SessionManager's server start does.
  const { host, turns, created } = fakeHost(undefined, (id) => runtime.serve(id, 'home'));
  const runtime = new BotRuntime(service, host);
  t.after(() => {
    runtime.stop();
  });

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

  // A rename reaches the live runtime once, ahead of the next message.
  await service.updateProfile(0, { name: 'Scout' });
  await runtime.send('Status?');
  await until(() => turns.length === 2);
  assert.match(
    turns[1]?.prompt ?? '',
    /^From DROIDEX, not the user\. .*\n\nYour name is Scout\.\n\nStatus\?$/s,
  );
  turns[1]?.end();
  await until(() => !service.snapshot().home.busy);
  await runtime.send('Thanks');
  await until(() => turns.length === 3);
  assert.equal(turns[2]?.prompt, 'Thanks');
});

test("the user's messages go before background updates, each in a turn of its own", async (t) => {
  const { service } = await openService(t);
  const { host, turns } = fakeHost();
  const runtime = new BotRuntime(service, host);
  t.after(() => {
    runtime.stop();
  });
  await runtime.open();
  await runtime.send('Review PR 904');
  await until(() => turns.length === 1);

  await runtime.notify({ source: 'child', text: 'The review child reported done.' });
  await runtime.send('Also draft the release notes');
  turns[0]?.end();
  await until(() => turns.length === 2);
  assert.equal(turns[1]?.prompt, 'Also draft the release notes');

  turns[1]?.end();
  await until(() => turns.length === 3);
  assert.equal(
    turns[2]?.prompt,
    'From DROIDEX, not the user. 1 update.\nThe review child reported done.',
  );
  await until(() => service.readRecord().inbox.length === 0);
});

test('a delivery a crash left in flight is sent again only when its row is missing', async (t) => {
  for (const [found, resent] of [
    ['not-delivered', true],
    ['unknown', false],
    ['delivered', false],
  ] as const) {
    const { path, service } = await openService(t);
    const segment = 'home-1';
    await service.startHomeSegment(
      {
        appSessionId: segment,
        login: { provider: 'claude' },
        botTools: botToolSet('home'),
        startedAt: 1,
      },
      { login: { provider: 'claude' }, modelId: 'opus' },
    );
    const messageId = await service.queueHomeMessage('Ship it');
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
    if (resent) {
      await until(() => turns.length === 1);
      assert.equal(turns[0]?.prompt, 'Ship it');
      assert.notEqual(turns[0]?.deliveryId, 'lost');
    } else {
      assert.deepEqual(turns, []);
      assert.deepEqual(restarted.service.snapshot().home.queued, []);
    }
    runtime.stop();
  }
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
