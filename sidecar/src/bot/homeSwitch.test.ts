import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BotHomeSettings, BotSnapshot, ModelInfo } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import { createHarness } from '../testing/sessionLifecycleHarness.js';
import { botToolSet, startBotSessionMcp } from './botMcpServer.js';
import { BotRuntime, type BotHomeHost } from './BotRuntime.js';
import { BotService, type BotHomeSettingsCommand } from './BotService.js';
import { BotStore } from './botStore.js';
import { homeCommand } from './homeSwitch.js';

const model = (id: string, efforts: ModelInfo['supportedReasoningEfforts']): ModelInfo => ({
  id,
  displayName: id,
  isCustom: false,
  supportedReasoningEfforts: efforts,
  defaultReasoningEffort: 'medium',
});
const models = {
  claude: [model('opus', ['medium', 'high']), model('haiku', ['low', 'medium'])],
  codex: [model('gpt-x', ['medium', 'xhigh'])],
};
const OLD_HOME = 'home-old';
const start: BotHomeSettings = {
  login: { provider: 'claude' },
  modelId: 'opus',
  reasoningEffort: 'high',
};
const toCodex = { login: { provider: 'codex' } } as const;

// Store commits, turns and host calls are the progress these tests wait on.
const waiting: (() => void)[] = [];
function progressed(): void {
  for (const resume of waiting.splice(0)) resume();
}
async function until(condition: () => boolean): Promise<void> {
  while (!condition()) await new Promise<void>((resume) => waiting.push(resume));
}

function limits(usedPercent: number) {
  const row = (harness: string) =>
    ({
      harness,
      signed_in: true,
      windows: [{ used_pct: usedPercent, resets_at: null, pool: null, observedAt: Date.now() - 1 }],
    }) as unknown as HarnessLimitRow;
  return { read: () => Promise.resolve({ harnesses: [row('claude'), row('codex')] }) };
}

/** Home on Claude Code, with the sessions a host holds and the calls a test steers. */
async function home(
  t: TestContext,
  options: { directory?: string; usedPercent?: number; unopened?: true } = {},
) {
  const directory = options.directory ?? (await mkdtemp(join(tmpdir(), 'droidex-home-switch-')));
  const wired: { runtime?: BotRuntime } = {};
  const commits: BotSnapshot['home'][] = [];
  const service = await BotService.open(
    directory,
    (batch) => {
      for (const event of batch.events) {
        if (event.kind === 'changed' && event.changes.home) commits.push(event.changes.home);
      }
      wired.runtime?.committed();
      progressed();
    },
    limits(options.usedPercent ?? 5),
  );
  if (!options.directory && !options.unopened) {
    await service.startHomeSegment(
      {
        appSessionId: OLD_HOME,
        login: start.login,
        botTools: botToolSet('home'),
        startedAt: 1,
      },
      start,
    );
  }
  const sessions = new Set([OLD_HOME]);
  const live = new Set([OLD_HOME]);
  const turns: { segment: string; prompt: string; end: () => void }[] = [];
  const created: string[] = [];
  const calls = { stopped: [] as string[], interrupted: [] as string[], resumed: [] as string[] };
  const settings: unknown[] = [];
  const accept = (segment: string, prompt: string) => {
    const settled = new Promise<void>((resolve) => {
      turns.push({ segment, prompt, end: resolve });
    });
    progressed();
    return Promise.resolve<AutomationDeliveryReceipt>({ status: 'accepted', settled });
  };
  const host: BotHomeHost = {
    whenSessionsKnown: () => Promise.resolve(),
    catalog: () => Promise.resolve([]),
    canRunHome: () => Promise.resolve(true),
    loginStatus: ({ provider }) =>
      Promise.resolve(
        provider === 'claude' || provider === 'codex'
          ? { readiness: 'ready', models: models[provider] }
          : undefined,
      ),
    homeFolder: () => Promise.resolve('/bot-home'),
    reserve: () => () => undefined,
    exists: (id) => sessions.has(id),
    isLive: (id) => live.has(id),
    create: (_command, id, launch) => {
      runtime.serve(id, 'home');
      sessions.add(id);
      live.add(id);
      created.push(id);
      progressed();
      const first = launch.firstTurn;
      first?.dispatched(accept(id, first.prompt() ?? ''));
      return Promise.resolve(true);
    },
    resume: (id) => {
      calls.resumed.push(id);
      live.add(id);
      return Promise.resolve();
    },
    updateSettings: (_id, change) => {
      settings.push(change);
      return Promise.resolve(true);
    },
    stop: (id) => {
      calls.stopped.push(id);
      live.delete(id);
      return Promise.resolve();
    },
    interrupt: (id) => {
      calls.interrupted.push(id);
      turns.findLast(({ segment }) => segment === id)?.end();
      return Promise.resolve();
    },
    deliver: (id, prompt) => {
      live.add(id);
      return accept(id, prompt);
    },
    reconcile: () => Promise.resolve('not-delivered'),
  };
  const runtime = new BotRuntime(service, host);
  wired.runtime = runtime;
  t.after(async () => {
    runtime.stop();
    // Ends behind the commits already queued, so none writes into a removed folder.
    await service.endHomeTurn();
    if (!options.directory) await rm(directory, { recursive: true, force: true });
  });
  if (!options.directory) await runtime.start();
  let requests = 0;
  const update = (changes: BotHomeSettingsCommand['changes'], interrupt = false) => {
    const { generation, settingsRevision } = service.readRecord().home;
    return runtime.updateHomeSettings({
      requestId: `change-${String((requests += 1))}`,
      expectedGeneration: generation,
      expectedRevision: settingsRevision,
      changes,
      interrupt,
    });
  };
  const settled = () =>
    until(() =>
      Object.values(service.readRecord().home.request?.fields ?? {}).every(
        ({ state }) => state !== 'pending',
      ),
    );
  return {
    directory,
    commits,
    service,
    runtime,
    host,
    sessions,
    live,
    turns,
    created,
    calls,
    settings,
    update,
    settled,
  };
}

test('a model change on the same harness is applied in place, and only an effort the model offers is kept', async (t) => {
  const { service, settings, created, update, settled } = await home(t);
  const reply = await update({ modelId: 'haiku', reasoningEffort: 'high' });
  assert.equal(reply.fields.reasoningEffort?.state, 'rejected');
  await settled();
  const { home: after } = service.readRecord();
  assert.equal(after.request?.fields.modelId?.state, 'applied');
  assert.equal(after.request.fields.reasoningEffort?.state, 'rejected');
  assert.deepEqual(after.settings, { ...start, modelId: 'haiku', reasoningEffort: 'medium' });
  assert.deepEqual(settings, [{ modelId: 'haiku', reasoningEffort: 'medium' }]);
  assert.equal(after.activeAppSessionId, OLD_HOME);
  assert.equal(after.generation, 0);
  assert.equal(after.settingsRevision, 1);
  assert.deepEqual(created, []);
});

test('a message sent during an in-place change waits for it, and a refused change keeps the old settings', async (t) => {
  const { service, runtime, host, turns, update, settled } = await home(t);
  let answer: (applied: boolean) => void = () => undefined;
  const change = t.mock.method(host, 'updateSettings', () => {
    const applied = new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    progressed();
    return applied;
  });
  await update({ modelId: 'haiku' });
  await until(() => change.mock.callCount() === 1);
  await runtime.send('Status?');
  // The queued message has had its chance to be claimed by the time a second commit lands.
  await service.updateProfile(0, { name: 'Scout' });
  assert.equal(turns.length, 0);
  answer(false);
  await settled();
  const { home: after } = service.readRecord();
  assert.equal(after.request?.fields.modelId?.state, 'rejected');
  assert.deepEqual(after.settings, start);
  assert.equal(after.settingsRevision, 0);
  await until(() => turns.length === 1);
  assert.equal(turns[0]?.segment, OLD_HOME);
});

test('a stale, repeated or overlapping request changes nothing', async (t) => {
  const { service, runtime, settings, update, settled } = await home(t);
  const command = {
    requestId: 'first',
    expectedGeneration: 0,
    expectedRevision: 0,
    changes: { modelId: 'haiku' },
  };
  await assert.rejects(runtime.updateHomeSettings({ ...command, expectedGeneration: 4 }), {
    code: 'stale',
    current: { revision: 0, generation: 0 },
  });
  const [, overlapping] = await Promise.allSettled([
    runtime.updateHomeSettings(command),
    update({ modelId: 'opus' }),
  ]);
  assert.equal(overlapping.status, 'rejected');
  await settled();
  // The same request again reads its outcome, though its revision has passed.
  const replay = await runtime.updateHomeSettings(command);
  assert.equal(replay.fields.modelId?.state, 'applied');
  assert.equal(settings.length, 1);
  assert.equal(service.readRecord().home.settingsRevision, 1);
});

test('another harness replaces Home after its turn ends, in one write, and hears a checkpoint from the store', async (t) => {
  const { service, runtime, commits, turns, created, calls, live, update, settled } = await home(t);
  await service.saveCommitment(undefined, {
    commitmentId: 'c_auth',
    title: 'Fix the auth test',
    goal: 'The auth test passes',
    scope: 'droidex',
    status: 'running',
    sourceMessageId: 'm1',
    preview: '',
    criteria: [{ id: 'k1', text: 'CI is green', evidence: 'ci', state: 'missing' }],
    changedAt: 1,
    createdAt: 1,
    outputs: [],
  });
  await runtime.send('Fix the auth test, <b>without</b> skipping it');
  await until(() => turns.length === 1 && service.readRecord().heard.length === 1);
  const oldTools = runtime.serve(OLD_HOME, 'home').handlers;

  const item = {
    title: 'Late',
    goal: 'Late',
    scope: 'Late',
    criteria: [{ text: 'Done', evidence: 'answer' }],
  };
  await update(toCodex);
  await until(() => created.length === 1);
  const candidate = created[0] ?? '';
  // The old Home is still Home while its turn runs, and a new message waits.
  await runtime.send('Then draft the notes');
  assert.equal(service.readRecord().home.activeAppSessionId, OLD_HOME);
  assert.deepEqual(calls, { stopped: [], interrupted: [], resumed: [] });
  assert.equal(turns.length, 1);
  await assert.rejects(async () => {
    await runtime.serve(candidate, 'home').handlers.item_save?.(item);
  }, /no longer active/);

  turns[0]?.end();
  await settled();
  const { home: after, segments } = service.readRecord();
  assert.equal(after.activeAppSessionId, candidate);
  assert.equal(after.generation, 1);
  assert.equal(after.switching, undefined);
  assert.deepEqual(after.settings, { ...toCodex, modelId: 'gpt-x', reasoningEffort: 'medium' });
  assert.deepEqual(
    segments.map(({ appSessionId }) => appSessionId),
    [OLD_HOME, candidate],
  );
  // The first commit that names the candidate already carries the whole change.
  const moved = commits.find(({ activeAppSessionId }) => activeAppSessionId === candidate);
  assert.deepEqual(
    [moved?.generation, moved?.settings, moved?.settingsRevision, moved?.switching],
    [1, after.settings, 1, undefined],
  );
  assert.equal(moved?.request?.fields.login?.state, 'applied');
  await until(() => turns.length === 2);
  assert.equal(live.has(OLD_HOME), false);
  await assert.rejects(async () => {
    await oldTools.item_save?.(item);
  }, /no longer active/);

  const { segment = '', prompt = '' } = turns.at(1) ?? {};
  assert.equal(segment, candidate);
  assert.match(prompt, /^<droidex>\nCheckpoint\./);
  assert.match(prompt, /c_auth \(revision 0, running\)[\s\S]*CI is green \(ci, missing\)/);
  assert.match(prompt, /Fix the auth test, &lt;b>without&lt;\/b> skipping it/);
  assert.match(prompt, /<\/droidex>\n\nThen draft the notes$/);
  // Then Home is woken to carry on, and the checkpoint is not repeated.
  await until(() => service.readRecord().home.queued.length === 0);
  turns[1]?.end();
  await until(() => turns.length === 3);
  assert.doesNotMatch(turns[2]?.prompt ?? '', /Checkpoint\./);
  assert.match(turns[2]?.prompt ?? '', /Carry on from the checkpoint/);
});

test('a running turn is interrupted only when the user asked, and only once the candidate is open', async (t) => {
  const { service, runtime, host, turns, calls, update, settled } = await home(t);
  await runtime.send('Investigate the crash');
  await until(() => turns.length === 1 && service.readRecord().heard.length === 1);
  const create = host.create;
  const opened: string[][] = [];
  t.mock.method(host, 'create', (...args: Parameters<BotHomeHost['create']>) => {
    opened.push([...calls.interrupted]);
    return create(...args);
  });
  await update(toCodex, true);
  await settled();
  assert.deepEqual(opened, [[]]);
  assert.deepEqual(calls.interrupted, [OLD_HOME]);
  // What was cut short reaches the new Home in the user's own words.
  await until(() => turns.length === 2);
  assert.match(turns[1]?.prompt ?? '', /Investigate the crash/);
});

test('a switch that fails leaves the old Home, its turn and queued messages as they were', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const failures: Record<string, (context: Awaited<ReturnType<typeof home>>) => void> = {
    'the candidate does not open': ({ host }) => {
      t.mock.method(host, 'create', () => Promise.resolve(true));
    },
    'the user turns the account off meanwhile': ({ host, service }) => {
      const create = host.create;
      t.mock.method(host, 'create', async (...args: Parameters<BotHomeHost['create']>) => {
        const { revision, ...delegation } = service.readRecord().delegation;
        await service.updateDelegation(revision, {
          ...delegation,
          logins: [{ ...toCodex, enabled: false }],
        });
        return create(...args);
      });
    },
    'the store cannot save it': ({ host }) => {
      const create = host.create;
      const save = BotStore.prototype.save;
      t.mock.method(host, 'create', (...args: Parameters<BotHomeHost['create']>) => {
        const saving = t.mock.method(
          BotStore.prototype,
          'save',
          function (this: BotStore, bot: Parameters<typeof save>[0]) {
            if (bot.home.generation === 0) return save.call(this, bot);
            saving.mock.restore();
            return Promise.reject(new Error('disk full'));
          },
        );
        return create(...args);
      });
    },
  };
  for (const [name, arrange] of Object.entries(failures)) {
    await t.test(name, async (t) => {
      const context = await home(t);
      const { service, runtime, turns, live, created, calls, update, settled } = context;
      await runtime.send('Review PR 904');
      await until(() => turns.length === 1 && service.readRecord().heard.length === 1);
      arrange(context);
      await update(toCodex);
      await runtime.send('And PR 905');
      turns[0]?.end();
      await settled();
      const { home: after, segments, handoffTo } = service.readRecord();
      assert.equal(after.request?.fields.login?.state, 'rejected');
      assert.equal(after.switching, undefined);
      assert.equal(after.activeAppSessionId, OLD_HOME);
      assert.equal(after.generation, 0);
      assert.deepEqual(after.settings, start);
      assert.equal(segments.length, 1);
      assert.equal(handoffTo, undefined);
      assert.deepEqual(calls.interrupted, []);
      await until(() => turns.length === 2);
      assert.deepEqual([turns[1]?.segment, turns[1]?.prompt], [OLD_HOME, 'And PR 905']);
      assert.deepEqual([...live], [OLD_HOME]);
      assert.ok(created.every((id) => calls.stopped.includes(id)));
    });
  }
});

test('an account Home cannot run on is refused before anything opens', async (t) => {
  const { service, host, created, update } = await home(t, { usedPercent: 100 });
  const exhausted = await update(toCodex);
  assert.match(JSON.stringify(exhausted.fields.login), /no quota left/);
  // Signed in, but its adapter is not proven to contain Home.
  t.mock.method(host, 'loginStatus', () =>
    Promise.resolve({ readiness: 'ready', models: models.codex }),
  );
  const unproven = await update({ login: { provider: 'devin' } });
  assert.match(JSON.stringify(unproven.fields.login), /not proven/);
  assert.deepEqual(created, []);
  assert.deepEqual(service.readRecord().home.settings, start);
});

test("opening Bot while the user's first harness choice is applied does not put a default in its place", async (t) => {
  const { service, runtime, host, created, update, settled } = await home(t, { unopened: true });
  const [claude] = models.claude;
  t.mock.method(host, 'catalog', () =>
    Promise.resolve([{ provider: 'claude', readiness: 'ready', models: [claude] }]),
  );
  const { create } = host;
  let release: () => void = () => undefined;
  const opening = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.mock.method(host, 'create', async (...args: Parameters<BotHomeHost['create']>) => {
    await opening;
    return create(...args);
  });
  await update(toCodex);
  await runtime.open();
  release();
  await settled();
  const { home: after, segments } = service.readRecord();
  assert.equal(after.activeAppSessionId, created[0]);
  assert.deepEqual(after.settings?.login, toCodex.login);
  assert.equal(segments.length, 1);
});

test('a candidate retired during a long turn is opened again before the switch commits', async (t) => {
  const { service, runtime, turns, created, live, update, settled } = await home(t);
  await runtime.send('Long job');
  await until(() => turns.length === 1 && service.readRecord().heard.length === 1);
  await update(toCodex);
  await until(() => created.length === 1);
  live.delete(created[0] ?? '');
  turns[0]?.end();
  await settled();
  assert.equal(created.length, 2);
  assert.equal(service.readRecord().home.activeAppSessionId, created[1]);
});

test('a restart rejects a switch it cut short and applies an in-place change again', async (t) => {
  for (const changes of [toCodex, { modelId: 'haiku' }]) {
    const first = await home(t);
    // The host never answers, as when the sidecar dies mid-change.
    const never = () => {
      progressed();
      return new Promise<never>(() => undefined);
    };
    const calls = [
      t.mock.method(first.host, 'create', never),
      t.mock.method(first.host, 'updateSettings', never),
    ];
    await first.update(changes);
    await until(() => calls.some(({ mock }) => mock.callCount() === 1));
    first.runtime.stop();

    const second = await home(t, { directory: first.directory });
    second.live.clear();
    await second.runtime.start();
    await second.settled();
    const { home: after } = second.service.readRecord();
    assert.equal(after.activeAppSessionId, OLD_HOME);
    assert.equal(after.switching, undefined);
    if ('login' in changes) {
      assert.equal(after.request?.fields.login?.state, 'rejected');
      assert.deepEqual(after.settings, start);
    } else {
      assert.equal(after.request?.fields.modelId?.state, 'applied');
      assert.deepEqual(second.settings, [{ modelId: 'haiku', reasoningEffort: 'medium' }]);
      assert.equal(after.settings?.modelId, 'haiku');
    }
  }
});

test('a new Home closed before its first turn is replaced by one that still hears the checkpoint', async (t) => {
  const { service, runtime, turns, live, created, update, settled } = await home(t);
  await runtime.send('Remember the release date');
  await until(() => turns.length === 1 && service.readRecord().heard.length === 1);
  turns[0]?.end();
  await until(() => !service.readRecord().home.busy);
  await update(toCodex);
  await settled();
  const unheard = created[0] ?? '';
  live.delete(unheard);

  await runtime.send('When is it?');
  await until(() => turns.length === 2);
  const { home: after, segments } = service.readRecord();
  assert.notEqual(after.activeAppSessionId, unheard);
  assert.equal(turns[1]?.segment, after.activeAppSessionId);
  assert.match(turns[1]?.prompt ?? '', /Remember the release date[\s\S]*When is it\?$/);
  assert.deepEqual(
    segments.map(({ appSessionId }) => appSessionId),
    [OLD_HOME, after.activeAppSessionId],
  );
});

test('a candidate opens live and idle through the real session lifecycle', async (t) => {
  const h = createHarness([], undefined, {
    startLocalMcpServers: (ref, kind) =>
      startBotSessionMcp(
        ref,
        kind,
        () => Promise.resolve({ servers: [], configs: [] }),
        () => ({ guidance: 'Home', handlers: {} }),
      ),
  });
  const opened = await h.lifecycle.createAutomatic(
    homeCommand({ login: { provider: 'droid' }, modelId: 'glm-5' }, '/tmp', 'Bot'),
    'candidate',
    { botTools: botToolSet('home') },
  );
  t.after(() => h.lifecycle.close('candidate'));
  assert.equal(opened, true);
  const created = h.events.find((event) => event.type === 'session.created');
  assert.equal(created?.session.appSessionId, 'candidate');
  assert.equal(created.session.sessionPurpose, 'bot');
  assert.equal(created.session.streaming, false);
  assert.equal(
    h.events.some((event) => event.type === 'error'),
    false,
  );
});
