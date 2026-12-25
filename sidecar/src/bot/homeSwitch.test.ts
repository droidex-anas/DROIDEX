import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BotHomeSettings, BotSnapshot, ModelInfo } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { mergeModelCatalog } from '../modelCatalog.js';
import { STANDARD_POOL } from '../providers/droid/factoryUsage.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import type { SessionManager } from '../SessionManager.js';
import { botToolSet } from './botMcpServer.js';
import { BotRuntime, type BotHomeHost } from './BotRuntime.js';
import {
  BotService,
  DROID_CORE_POOL,
  type BotHomeSettingsCommand,
  type BotQuotaReader,
} from './BotService.js';
import { BotStore, type BotRecord } from './botStore.js';
import { heldUntil } from './homeHolds.js';
import { noChatsOrProjects, withoutContext, homeHostOf } from './watchesTestSupport.js';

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
function wasHeard(service: BotService): boolean {
  return service
    .readRecord()
    .conversation.some((message) => message.kind === 'user' && message.delivery === 'delivered');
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

/** Runs `react` inside each store write, after the record is on disk and before Bot hears it is. */
function duringSave(t: TestContext, react: (bot: BotRecord) => void): void {
  const save = BotStore.prototype.save;
  t.mock.method(BotStore.prototype, 'save', async function (this: BotStore, bot: BotRecord) {
    const saved = await save.call(this, bot);
    react(bot);
    return saved;
  });
}

/** Moves mocked time on, once the step that just made progress has set its timer. */
async function pass(t: TestContext, ms: number): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(ms);
}

/** Fails the first store write that `matches`. */
function failSave(t: TestContext, matches: (bot: BotRecord) => boolean): void {
  const save = BotStore.prototype.save;
  let failed = false;
  t.mock.method(BotStore.prototype, 'save', function (this: BotStore, bot: BotRecord) {
    if (failed || !matches(bot)) return save.call(this, bot);
    failed = true;
    return Promise.reject(new Error('disk full'));
  });
}

/** Home on Claude Code unless `settings` say otherwise, with the sessions a host holds and the calls a test steers. */
async function home(
  t: TestContext,
  options: {
    directory?: string;
    usedPercent?: number;
    unopened?: true;
    settings?: BotHomeSettings;
    limits?: BotQuotaReader;
  } = {},
) {
  const initial = options.settings ?? start;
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
    options.limits ?? limits(options.usedPercent ?? 5),
  );
  if (!options.directory && !options.unopened) {
    await service.startHomeSegment(
      { appSessionId: OLD_HOME, login: initial.login, botTools: botToolSet('home'), startedAt: 1 },
      initial,
    );
    await service.placeHome('/bot-home');
  }
  const sessions = new Set([OLD_HOME]);
  const live = new Set([OLD_HOME]);
  const turns: { segment: string; prompt: string; end: () => void }[] = [];
  const created: string[] = [];
  const calls = { stopped: [] as string[], interrupted: [] as string[], resumed: [] as string[] };
  const settings: unknown[] = [];
  const accept = (segment: string, prompt: string) => {
    const settled = new Promise<void>((resolve) => {
      turns.push({ segment, prompt: withoutContext(prompt), end: resolve });
    });
    progressed();
    return Promise.resolve<AutomationDeliveryReceipt>({ status: 'accepted', settled });
  };
  const host: BotHomeHost = {
    ...noChatsOrProjects,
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
    knownFolders: () => Promise.resolve([]),
    readAltLogin: () => Promise.resolve({ readiness: 'unauthenticated', models: [] }),
    reserve: () => () => undefined,
    exists: (id) => sessions.has(id),
    isResumable: (id) => sessions.has(id),
    isLive: (id) => live.has(id),
    isWorking: () => false,
    readLatest: () => Promise.resolve({}),
    readPage: () => Promise.resolve({ rows: [] }),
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
    setAutonomy: () => Promise.resolve(true),
    summary: () => undefined,
    stop: (id) => {
      calls.stopped.push(id);
      live.delete(id);
      progressed();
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
    steer: () => Promise.resolve('declined'),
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
  // Its settings may have reached the harness before it closed, so the confirmed ones go back.
  change.mock.mockImplementation(() => Promise.resolve(true));
  answer(false);
  await settled();
  assert.deepEqual(change.mock.calls.at(-1)?.arguments, [
    OLD_HOME,
    { modelId: 'opus', reasoningEffort: 'high' },
  ]);
  const { home: after } = service.readRecord();
  assert.equal(after.request?.fields.modelId?.state, 'rejected');
  assert.deepEqual(after.settings, start);
  assert.equal(after.settingsRevision, 0);
  await until(() => turns.length === 1);
  assert.equal(turns[0]?.segment, OLD_HOME);
});

test('a change the store cannot save is taken back from the running harness before it reads as rejected', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const { service, runtime, host, turns, update } = await home(t);
  let running = 'opus';
  t.mock.method(host, 'updateSettings', (_id: string, { modelId }: { modelId: string }) => {
    running = modelId;
    return Promise.resolve(true);
  });
  failSave(t, ({ home }) => home.settings?.modelId === 'haiku');
  let whenRejected: string | undefined;
  duringSave(t, ({ home }) => {
    if (home.request?.fields.modelId?.state === 'rejected') whenRejected ??= running;
  });
  await update({ modelId: 'haiku' });
  await runtime.send('Status?');
  await until(() => turns.length === 1);
  assert.equal(whenRejected, 'opus');
  assert.equal(running, 'opus');
  assert.deepEqual(service.readRecord().home.settings, start);
  assert.equal(turns[0]?.segment, OLD_HOME);
});

test('a Home that cannot be put back on its confirmed settings is replaced by a fresh one on them', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const { service, runtime, host, turns, calls, update } = await home(t);
  await runtime.send('Remember the release date');
  await until(() => turns.length === 1 && wasHeard(service));
  turns[0]?.end();
  await until(() => !service.readRecord().home.busy);
  // As Claude Code does when the model lands and the effort after it fails, and then nothing else does.
  t.mock.method(host, 'updateSettings', () => Promise.reject(new Error('effort not applied')));
  const create = t.mock.method(host, 'create', host.create);
  await update({ modelId: 'haiku' });
  await runtime.send('When is it?');
  await until(() => turns.length === 2);
  const { home: after } = service.readRecord();
  assert.equal(after.request?.fields.modelId?.state, 'rejected');
  assert.deepEqual(after.settings, start);
  assert.notEqual(after.activeAppSessionId, OLD_HOME);
  assert.equal(create.mock.calls[0]?.arguments[0].modelId, 'opus');
  assert.match(turns[1]?.prompt ?? '', /Remember the release date[\s\S]*When is it\?$/);
  assert.deepEqual(calls.stopped, [OLD_HOME]);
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

test('a rejected request sent again after a later one does not run a second time', async (t) => {
  const { service, runtime, host, update, settled } = await home(t);
  const change = t.mock.method(host, 'updateSettings', () => Promise.resolve(true));
  change.mock.mockImplementationOnce(() => Promise.resolve(false));
  const command = {
    requestId: 'first',
    expectedGeneration: 0,
    expectedRevision: 0,
    changes: { modelId: 'haiku' },
  };
  await runtime.updateHomeSettings(command);
  await settled();
  await update({ modelId: 'unlisted' });
  // Neither request changed Home, so the first one's revision is still the current one.
  await assert.rejects(runtime.updateHomeSettings(command), {
    code: 'stale',
    current: { revision: 0, generation: 0 },
  });
  assert.deepEqual(service.readRecord().home.settings, start);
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
  await until(() => turns.length === 1 && wasHeard(service));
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
  await until(() => turns.length === 1 && wasHeard(service));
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
    'the candidate registers but never finishes starting': ({ host }) => {
      const { updateSettings } = host;
      t.mock.method(host, 'updateSettings', (...args: Parameters<BotHomeHost['updateSettings']>) =>
        args[0] === OLD_HOME
          ? updateSettings(...args)
          : Promise.reject(new Error('initialization failed')),
      );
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
      await until(() => turns.length === 1 && wasHeard(service));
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

test('a requested interrupt spares the old Home when the candidate already cannot take over', async (t) => {
  const { service, runtime, host, turns, calls, update, settled } = await home(t);
  await runtime.send('Review PR 904');
  await until(() => turns.length === 1 && wasHeard(service));
  const { create } = host;
  t.mock.method(host, 'create', async (...args: Parameters<BotHomeHost['create']>) => {
    const { revision, ...delegation } = service.readRecord().delegation;
    await service.updateDelegation(revision, {
      ...delegation,
      logins: [{ ...toCodex, enabled: false }],
    });
    return create(...args);
  });
  await update(toCodex, true);
  await settled();
  assert.deepEqual(calls.interrupted, []);
  assert.equal(service.readRecord().home.activeAppSessionId, OLD_HOME);
});

test('a candidate lost while its switch is being saved hands Home back to the old one', async (t) => {
  const { service, runtime, commits, turns, created, calls, live, update } = await home(t);
  await runtime.send('Review PR 904');
  await until(() => turns.length === 1 && wasHeard(service));
  duringSave(t, ({ home }) => {
    if (home.activeAppSessionId === created[0]) live.delete(created[0] ?? '');
  });
  await update(toCodex, true);
  await until(() => turns.length === 2);
  const { home: after, segments, handoffTo } = service.readRecord();
  assert.equal(after.activeAppSessionId, OLD_HOME);
  assert.equal(after.request?.fields.login?.state, 'rejected');
  // The switch never read as applied on the way there.
  assert.ok(commits.every(({ request }) => request?.fields.login?.state !== 'applied'));
  assert.deepEqual(after.settings, start);
  assert.deepEqual(
    segments.map(({ appSessionId }) => appSessionId),
    [OLD_HOME],
  );
  assert.equal(handoffTo, undefined);
  assert.deepEqual(calls.stopped, created);
  // Its turn was interrupted for nothing, so it is told to finish that work.
  assert.equal(turns[1]?.segment, OLD_HOME);
  assert.match(turns[1]?.prompt ?? '', /the move failed\. Carry on/);
});

test('a shutdown that closes the candidate while its switch is being saved leaves the old Home', async (t) => {
  const { directory, service, runtime, commits, created, live, update } = await home(t);
  let saved = false;
  duringSave(t, ({ home }) => {
    if (home.activeAppSessionId !== created[0]) return;
    live.clear();
    runtime.stop();
    saved = true;
    progressed();
  });
  await update(toCodex);
  await until(() => saved);
  // Runs behind the switch's own commit.
  await service.endHomeTurn();
  assert.ok(commits.every(({ request }) => request?.fields.login?.state !== 'applied'));

  const restarted = await home(t, { directory });
  await restarted.runtime.start();
  const { home: after, segments } = restarted.service.readRecord();
  assert.equal(after.activeAppSessionId, OLD_HOME);
  assert.deepEqual(after.settings, start);
  assert.equal(after.request?.fields.login?.state, 'rejected');
  assert.equal(segments.length, 1);
});

test("a quota hold on the old account does not delay the new Home's background work", async (t) => {
  const { service, turns, created, update } = await home(t);
  await service.queueInboxItem({ source: 'child', text: 'The child reported.' }, 0);
  await service.holdInbox(Date.now() + 60_000, 'No room.');
  await update(toCodex);
  await until(() => service.readRecord().home.activeAppSessionId === created[0]);
  assert.equal(service.readRecord().holds.updates, undefined);
  await until(() => turns.length === 1);
  assert.equal(turns[0]?.segment, created[0]);
});

test("background work on a Droid Core model keeps to the user's line for the Core pool", async (t) => {
  const observedAt = Date.now() - 1;
  const row = {
    harness: 'droid',
    profile: 'main',
    signed_in: true,
    windows: [
      { used_pct: 4, resets_at: null, pool: STANDARD_POOL, observedAt },
      { used_pct: 95, resets_at: null, pool: DROID_CORE_POOL, observedAt },
    ],
  } as unknown as HarnessLimitRow;
  const { service, runtime, host, turns } = await home(t, {
    settings: { login: { provider: 'droid' }, modelId: 'glm', reasoningEffort: 'medium' },
    limits: { read: () => Promise.resolve({ harnesses: [row] }) },
  });
  // Droid's own row, through the catalog and host the app runs: it names no quota pool.
  const models = mergeModelCatalog([
    {
      id: 'glm',
      displayName: 'GLM',
      modelProvider: 'factory',
      tokenMultiplier: 0.56,
      supportedReasoningEfforts: ['medium'],
      defaultReasoningEffort: 'medium',
    },
  ]);
  const { loginStatus } = homeHostOf({
    whenHarnessChecked: () => Promise.resolve(),
    chatProviderCatalog: () => Promise.resolve([{ provider: 'droid', readiness: 'ready', models }]),
  } as unknown as SessionManager);
  t.mock.method(host, 'loginStatus', loginStatus);
  await service.queueInboxItem({ source: 'child', text: 'The child reported.' }, 0);
  await runtime.start();
  await until(() => turns.length > 0 || heldUntil(service.readRecord(), 'updates') > Date.now());
  assert.equal(turns.length, 0);
  // The user's own message still goes, and brings what waited.
  await runtime.send('Status?');
  await until(() => turns.length === 1);
  assert.match(turns[0]?.prompt ?? '', /The child reported\.[^]*Status\?$/);
});

test("an Alt account's model is checked against its own list, which opens with the new Home", async (t) => {
  const alt = { login: { provider: 'droid', droidProfile: 'alt' } } as const;
  const cases = [
    { changes: alt, settings: { ...alt, modelId: 'alt-only', reasoningEffort: 'medium' } },
    { changes: { ...alt, modelId: 'alt-only', reasoningEffort: 'xhigh' } as const },
  ];
  for (const { changes, settings } of cases) {
    const { service, host, created, live, update, settled } = await home(t);
    t.mock.method(host, 'loginStatus', () =>
      Promise.resolve({
        readiness: 'ready',
        defaultModelId: 'alt-only',
        models: live.has(created[0] ?? '') ? [model('alt-only', ['low', 'medium'])] : [],
      }),
    );
    await update(changes);
    await settled();
    const { home: after } = service.readRecord();
    if (settings) assert.deepEqual(after.settings, settings);
    else {
      assert.match(JSON.stringify(after.request?.fields), /does not offer xhigh/);
      assert.deepEqual(after.settings, start);
    }
  }
});

test('a session whose runtime exited or is closing does not count as live', () => {
  const liveness = (session: object, turn: object) =>
    homeHostOf({
      registry: { getLive: () => ({ session, turn }) },
    } as unknown as SessionManager).isLive('home');
  assert.equal(liveness({ isClosed: false }, {}), true);
  assert.equal(liveness({ isClosed: true }, {}), false);
  assert.equal(liveness({ isClosed: false }, { closeMode: 'discard-pending' }), false);
});

test('a candidate that hangs while starting gives way to the old Home', async (t) => {
  const { service, host, calls, created, update } = await home(t);
  const starting = t.mock.method(host, 'updateSettings', () => {
    progressed();
    return new Promise<never>(() => undefined);
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await update(toCodex);
  await until(() => starting.mock.callCount() === 1);
  await pass(t, 60_000);
  await until(() => service.readRecord().home.request?.fields.login?.state === 'rejected');
  assert.equal(service.readRecord().home.activeAppSessionId, OLD_HOME);
  assert.deepEqual(calls.stopped, created);
});

test('a Home session that fails to close is closed again', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const { host, live, update } = await home(t);
  const { stop } = host;
  let attempts = 0;
  t.mock.method(host, 'stop', (id: string) => {
    attempts += 1;
    progressed();
    return attempts === 1 ? Promise.reject(new Error('still busy')) : stop(id);
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await update(toCodex);
  await until(() => attempts === 1);
  await pass(t, 5_000);
  await until(() => !live.has(OLD_HOME));
  assert.equal(attempts, 2);
});

test('an account Home cannot run on is refused before anything opens', async (t) => {
  const { service, host, created, update } = await home(t, { usedPercent: 100 });
  const exhausted = await update(toCodex);
  assert.match(JSON.stringify(exhausted.fields.login), /no quota left/);
  // Signed in, but only Bot's children run there.
  t.mock.method(host, 'loginStatus', () =>
    Promise.resolve({ readiness: 'ready', models: models.codex }),
  );
  const unproven = await update({ login: { provider: 'devin' } });
  assert.match(JSON.stringify(unproven.fields.login), /cannot run on this agent/);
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
  await until(() => turns.length === 1 && wasHeard(service));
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
    await first.runtime.send('Hello');
    await until(() => wasHeard(first.service));
    first.turns[0]?.end();
    await until(() => !first.service.readRecord().home.busy);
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
  const { service, runtime, turns, live, created, calls, update } = await home(t);
  await runtime.send('Remember the release date');
  await until(() => turns.length === 1 && wasHeard(service));
  turns[0]?.end();
  await until(() => !service.readRecord().home.busy);
  await update(toCodex);
  await until(() => calls.stopped.includes(OLD_HOME));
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

test('a first Home closed before it ever took a turn gives way to a fresh one', async (t) => {
  const { runtime, service, turns, live } = await home(t);
  live.delete(OLD_HOME);
  await runtime.send('Status?');
  await until(() => turns.length === 1);
  assert.notEqual(turns[0]?.segment, OLD_HOME);
  assert.equal(turns[0]?.segment, service.readRecord().home.activeAppSessionId);
  assert.equal(turns[0]?.prompt, 'Status?');
});
