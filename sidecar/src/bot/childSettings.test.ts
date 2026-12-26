import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { ModelInfo } from '@droidex/protocol';
import { STANDARD_POOL } from '../providers/droid/factoryUsage.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import { DROID_CORE_POOL, type BotService } from './BotService.js';
import { activeChild } from './botStore.js';
import type { ChildStartInput } from './childLaunch.js';
import { fixture } from './childLaunchTestSupport.js';
import { messageChild } from './childMessages.js';
import { followChildSettings, updateChildSettings } from './childSettings.js';

type Change = Omit<Parameters<typeof updateChildSettings>[1], 'chat' | 'expectedRevision'>;

const model = (id: string, provider: string): ModelInfo => ({
  id,
  displayName: id,
  provider,
  isCustom: false,
  defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: ['low', 'medium', 'high'],
});

/** Standard is past the user's line on Droid; Droid Core is not. */
const droidQuota = (codex: HarnessLimitRow, standard = 98): HarnessLimitRow => ({
  ...codex,
  harness: 'droid',
  profile: 'main',
  unavailable: undefined,
  observedAt: Date.now(),
  windows: [
    { pool: STANDARD_POOL, window: 'five_hour', used_pct: standard, resets_at: null },
    { pool: DROID_CORE_POOL, window: 'five_hour', used_pct: 10, resets_at: null },
  ],
});

/** One child whose brief arrived, on a chat that keeps its own settings as a session does. */
async function runningChild(t: TestContext, start: Partial<ChildStartInput>) {
  const f = await fixture(t);
  const { host, service, quota } = f;
  f.setQuotaReader(() => [quota, droidQuota(quota)]);
  const { revision, ...delegation } = service.readRecord().delegation;
  await service.updateDelegation(revision, {
    ...delegation,
    logins: (['codex', 'droid'] as const).map((provider) => ({
      login: { provider },
      enabled: true,
    })),
  });
  host.catalog = () =>
    Promise.resolve([
      {
        provider: 'codex',
        readiness: 'ready',
        models: [model('sol', 'openai'), model('luna', 'openai')],
      },
      {
        provider: 'droid',
        readiness: 'ready',
        models: [model('glm', 'factory'), model('opus', 'anthropic')],
      },
    ]);
  const session: NonNullable<ReturnType<typeof host.summary>> = { autonomy: 'off' };
  const sent: string[] = [];
  const { create } = host;
  host.create = (command, id, launch) => {
    session.modelId = command.modelId ?? undefined;
    session.reasoningEffort = command.reasoningEffort ?? undefined;
    session.autonomy = command.autonomy;
    return create(command, id, launch);
  };
  host.summary = () => ({ ...session });
  host.updateSettings = (_id, { modelId, reasoningEffort }) => {
    Object.assign(session, { modelId, reasoningEffort: reasoningEffort ?? undefined });
    return Promise.resolve(true);
  };
  host.setAutonomy = (_id, autonomy) => {
    session.autonomy = autonomy;
    return Promise.resolve(true);
  };
  host.deliver = async (_id, _prompt, _isCurrent, _deliveryId, prepare) => {
    const error = await prepare?.();
    if (error) return { status: 'unavailable', error };
    sent.push([session.modelId, session.reasoningEffort, session.autonomy].join(' '));
    return { status: 'accepted', settled: Promise.resolve() };
  };
  const { chat } = await f.launcher().start({ ...f.input, ...start }, () => undefined);
  const requireCurrent = () => undefined;
  const child = (bot: BotService = service) => {
    const found = bot.peek((record) => activeChild(record, chat));
    assert.ok(found);
    return found;
  };
  return {
    ...f,
    chat,
    session,
    sent,
    child,
    change: (fields: Change, expectedRevision = child().settingsRevision, byUser = false) =>
      updateChildSettings(
        { service, host, children: f.launcher(), requireCurrent, byUser },
        { chat, expectedRevision, ...fields },
      ),
    message: (bot: BotService = service, now = false) =>
      messageChild({ service: bot, host, requireCurrent }, 'turn-1', {
        chat,
        text: 'Go on.',
        ...(now && { when: 'now' }),
      }),
    delegate: async (change: Partial<typeof delegation>) => {
      const { revision: expected, ...current } = service.readRecord().delegation;
      await service.updateDelegation(expected, { ...current, ...change });
    },
  };
}

const writer = {
  kind: 'implement',
  route: { login: { provider: 'codex' }, modelId: 'sol' },
} as const;

test('an idle child changes at once and a busy one before its next message', async (t) => {
  const f = await runningChild(t, writer);
  const idle = await f.change({ model: 'luna', effort: 'high', autonomy: 'high' });
  const applied = { state: 'applied' };
  assert.deepEqual(idle.fields, { model: applied, effort: applied, autonomy: applied });
  assert.deepEqual(f.session, { modelId: 'luna', reasoningEffort: 'high', autonomy: 'high' });

  f.session.streaming = true;
  const busy = await f.change({ model: 'sol', autonomy: 'low' }, idle.settingsRevision);
  assert.equal(busy.fields.model?.state, 'pending');
  assert.equal(busy.fields.autonomy?.state, 'pending');
  assert.equal(busy.settings.modelId, 'luna');
  assert.equal(f.session.modelId, 'luna');

  f.session.streaming = false;
  await f.message();
  assert.deepEqual(f.sent, ['sol medium low']);
  assert.equal(f.child().settings.modelId, 'sol');
  assert.equal(f.child().pending, undefined);
});

test('Bot raises a child no higher than the user set it, and never one that only reads', async (t) => {
  const f = await runningChild(t, writer);
  const byUser = (fields: Change) => f.change(fields, undefined, true);
  await byUser({ autonomy: 'low' });
  assert.match((await f.change({ autonomy: 'medium' })).fields.autonomy?.reason ?? '', /user set/);
  assert.equal((await f.change({ autonomy: 'off' })).fields.autonomy?.state, 'applied');
  assert.equal((await f.change({ autonomy: 'low' })).fields.autonomy?.state, 'applied');
  await byUser({ autonomy: 'high' });
  assert.equal(f.session.autonomy, 'high');

  const reader = await runningChild(t, { route: writer.route });
  assert.match((await reader.change({ autonomy: 'low' })).fields.autonomy?.reason ?? '', /reads/);
});

test("the user's pins and their own change in the chat stand over what Bot asks for", async (t) => {
  const f = await runningChild(t, writer);
  await f.delegate({ pins: [{ kind: 'implement', reasoningEffort: 'medium' }] });
  assert.match((await f.change({ effort: 'high' })).fields.effort?.reason ?? '', /pinned/);
  await f.delegate({
    pins: [],
    depthModels: [{ login: { provider: 'codex' }, depth: 'standard', modelId: 'sol' }],
  });
  assert.match((await f.change({ model: 'luna' })).fields.model?.reason ?? '', /requires sol/);

  // A pin set while a change waits: the change was never checked against it.
  await f.delegate({ depthModels: [] });
  f.session.streaming = true;
  assert.equal((await f.change({ model: 'luna' })).fields.model?.state, 'pending');
  await f.delegate({ pins: [{ kind: 'implement', modelId: 'sol' }] });
  f.session.streaming = false;
  await f.message();
  assert.deepEqual(f.sent, ['sol medium high']);

  await f.delegate({ pins: [] });
  const { settingsRevision } = f.child();
  f.session.modelId = 'luna';
  const stale = await f.change({ effort: 'low' }, settingsRevision);
  assert.equal(stale.fields.effort?.state, 'rejected');
  assert.equal(stale.settings.modelId, 'luna');
  assert.ok(stale.settingsRevision > settingsRevision);
  assert.equal(f.child().settings.modelId, 'luna');
  assert.equal(f.session.reasoningEffort, 'medium');
});

for (const reached of [true, false]) {
  test(`a change cut short by a crash ${reached ? 'after' : 'before'} it reached the chat is settled by the chat`, async (t) => {
    const f = await runningChild(t, writer);
    const apply = f.host.updateSettings;
    const cut = new Promise<void>((resolve) => {
      f.host.updateSettings = async (...args) => {
        if (reached) await apply(...args);
        resolve();
        return new Promise(() => undefined);
      };
    });
    void f.change({ model: 'luna' });
    await cut;

    f.host.updateSettings = apply;
    const restored = await f.open();
    await followChildSettings(restored, f.host, f.chat);
    assert.equal(f.child(restored).settings.modelId, reached ? 'luna' : 'sol');
    assert.equal(f.child(restored).pending?.settings.modelId, reached ? undefined : 'luna');
    await f.message(restored);
    assert.deepEqual(f.sent, ['luna medium high']);
    assert.equal(f.child(restored).settings.modelId, 'luna');
    assert.equal(f.child(restored).pending, undefined);
  });
}

test('a model its login does not offer, a pool over the quota line, or one the harness refuses is rejected', async (t) => {
  const f = await runningChild(t, {
    route: { login: { provider: 'droid' }, modelId: 'glm' },
  });
  assert.match((await f.change({ model: 'sol' })).fields.model?.reason ?? '', /does not offer/);
  assert.match((await f.change({ model: 'opus' })).fields.model?.reason ?? '', /Quota at 98%/);
  f.setQuotaReader(() => [{ ...droidQuota(f.quota, 100), afterStandard: 'extra_usage' }]);
  assert.match((await f.change({ model: 'opus' })).fields.model?.reason ?? '', /extra usage/);

  f.host.updateSettings = () => Promise.reject(new Error('That effort is not offered.'));
  const refused = await f.change({ effort: 'high' });
  assert.deepEqual(refused.fields.effort, {
    state: 'rejected',
    reason: 'That effort is not offered.',
  });
  assert.equal(refused.pendingSettings, undefined);
  assert.equal(f.child().settings.modelId, 'glm');
});

test('a message its account has no room for is not sent, and leaves the running turn alone', async (t) => {
  const f = await runningChild(t, writer);
  const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
  const windows = [{ pool: null, window: 'five_hour' as const, used_pct: 95, resets_at: resetsAt }];
  const full = { ...f.quota, unavailable: undefined, observedAt: Date.now(), windows };
  f.setQuotaReader(() => [full]);
  const interrupt = t.mock.method(f.host, 'interrupt');
  const refused = await f.message();
  assert.equal(refused.state, 'not-delivered');
  assert.match(refused.next ?? '', /has room again .+ Nothing was sent/);

  f.host.deliver = () => Promise.resolve({ status: 'busy', retryOn: 'target' });
  assert.equal((await f.message(f.service, true)).state, 'not-delivered');
  assert.equal(interrupt.mock.callCount(), 0);
  assert.deepEqual(f.sent, []);
});
