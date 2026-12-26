import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BotLogin } from '@droidex/protocol';
import { STANDARD_POOL } from '../providers/droid/factoryUsage.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import { initWorktreeRepo } from '../testing/projectRuntimeFixture.js';
import { BotService, DROID_CORE_POOL, loginKey } from './BotService.js';
import { BotChildLauncher, type ChildStartInput } from './childLaunch.js';
import { launched, noPrs, onlyLogins } from './childLaunchTestSupport.js';
import { fakeHost } from './watchesTestSupport.js';

async function fixture(t: TestContext) {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'droidex-child-routing-')));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await initWorktreeRepo(workspace);

  const claude = { provider: 'claude' } as const;
  const codex = { provider: 'codex' } as const;
  const quota = (harness: HarnessLimitRow['harness']): HarnessLimitRow => ({
    harness,
    profile: null,
    label: harness,
    signed_in: true,
    usage: 'unknown',
    state: 'unknown',
    unavailable: 'no_plan_limits',
    windows: [],
    five_hour_used_pct: null,
    five_hour_resets_at: null,
    weekly_used_pct: null,
    weekly_resets_at: null,
    extra: null,
    note: null,
  });
  // Every Droid login has spent Standard, and Main has spent Droid Core too.
  const droidQuota = (profile: HarnessLimitRow['profile']): HarnessLimitRow => ({
    ...quota('droid'),
    profile,
    unavailable: undefined,
    afterStandard: 'droid_core',
    observedAt: Date.now(),
    windows: [
      { pool: STANDARD_POOL, window: 'five_hour', used_pct: 98, resets_at: null },
      {
        pool: DROID_CORE_POOL,
        window: 'five_hour',
        used_pct: profile === 'main' ? 98 : 10,
        resets_at: null,
      },
    ],
  });
  const open = () =>
    BotService.open(join(workspace, 'history'), () => undefined, {
      read: (provider, { profile } = {}) =>
        Promise.resolve({
          harnesses: provider ? [profile ? droidQuota(profile) : quota(provider)] : [],
        }),
    });
  const service = await open();
  await service.updateDelegation(0, {
    ...service.readRecord().delegation,
    logins: [claude, codex].map((login) => ({ login, enabled: true })),
    depthModels: [{ login: claude, depth: 'deep', modelId: 'opus' }],
    unmetered: true,
    workspaces: [workspace],
  });
  const input: ChildStartInput = {
    commitmentId: 'c_review',
    workspace,
    brief: 'Review the change.',
    doneWhen: 'The review is delivered.',
    kind: 'review',
    depth: 'deep',
    route: 'auto',
  };
  await service.saveCommitment(undefined, {
    commitmentId: input.commitmentId,
    sourceMessageId: 'user-1',
    title: 'Implement and review',
    scope: 'The granted repository',
    goal: 'Implement and review the change',
    status: 'ready',
    preview: 'Ready',
    criteria: [{ id: 'k_review', text: 'Review delivered', evidence: 'review', state: 'missing' }],
    outputs: [],
    createdAt: 1,
    changedAt: 1,
  });
  const { host, delivered } = fakeHost(() => undefined);
  host.catalog = () =>
    Promise.resolve([
      {
        ...codex,
        readiness: 'ready',
        models: [{ id: 'sol', displayName: 'Sol', isCustom: false }],
      },
      {
        ...claude,
        readiness: 'ready',
        models: [
          { id: 'sonnet', displayName: 'Sonnet', isCustom: false },
          { id: 'opus', displayName: 'Opus', isCustom: false },
        ],
      },
      { provider: 'droid', readiness: 'unauthenticated', models: [] },
    ]);
  const allowOnly = async (...logins: BotLogin[]) => {
    const { revision, ...delegation } = service.readRecord().delegation;
    await service.updateDelegation(revision, {
      ...delegation,
      logins: onlyLogins(...logins),
    });
  };
  return {
    input,
    claude,
    allowOnly,
    host,
    service,
    delivered,
    open,
    disableClaude: () => {
      host.canRunHome = (provider) => Promise.resolve(provider !== 'claude');
    },
    launcher: (bot = service) => new BotChildLauncher(bot, host, () => undefined, noPrs),
  };
}

test('automatic review uses a different harness even after the implementer was replaced and stopped', async (t) => {
  const f = await fixture(t);
  const requireCurrent = () => undefined;
  const launcher = f.launcher();
  const implementation = { ...f.input, kind: 'implement' as const };
  const review = { ...f.input, kind: 'review' as const };
  const author = await launched(launcher.start(implementation, requireCurrent));
  assert.equal(author.harness, 'codex');
  assert.equal(
    (await launcher.route(review, requireCurrent)).candidates[0]?.login.provider,
    'claude',
  );

  await launcher.stop(author.chat, requireCurrent);
  const replacement = await launcher.start(implementation, requireCurrent);
  assert.notEqual(replacement.chat, author.chat);
  await launcher.stop(replacement.chat, requireCurrent);
  const restored = f.launcher(await f.open());
  const { candidates } = await restored.route({ ...review, prefer: 'codex' }, requireCurrent);
  assert.deepEqual(
    candidates.map(({ login }) => login.provider),
    ['claude', 'codex'],
  );
  assert.match(candidates[0].reason, /independent review harness/);
  assert.equal((await launched(restored.start(review, requireCurrent))).harness, 'claude');
});

test('automatic review falls back to the author harness with an explicit route reason', async (t) => {
  const f = await fixture(t);
  const requireCurrent = () => undefined;
  const launcher = f.launcher();
  await launcher.start({ ...f.input, kind: 'implement' }, requireCurrent);
  f.disableClaude();

  const review = { ...f.input, kind: 'review' as const };
  const { candidates } = await launcher.route(review, requireCurrent);
  assert.deepEqual(
    candidates.map(({ login }) => login.provider),
    ['codex'],
  );
  assert.match(candidates[0].reason, /author harness, last resort/);
  assert.equal((await launched(launcher.start(review, requireCurrent))).harness, 'codex');
});

test('chat_start refuses an explicit model that conflicts with Customize for that login and depth', async (t) => {
  const f = await fixture(t);
  const requireCurrent = () => undefined;
  const launcher = f.launcher();
  await assert.rejects(
    launcher.start({ ...f.input, route: { login: f.claude, modelId: 'sonnet' } }, requireCurrent),
    /sonnet.*Customize.*deep.*opus/,
  );
  assert.equal(f.service.readRecord().intents.length, 0);
  assert.deepEqual(f.service.readRecord().admission.admittedAt, {});
  assert.equal(f.delivered.length, 0);
  const launch = await launched(
    launcher.start({ ...f.input, route: { login: f.claude, modelId: 'opus' } }, requireCurrent),
  );
  assert.equal(launch.model, 'opus');
  assert.equal(launch.delivery, 'delivered');
});

test('a Droid Alt login runs every kind of child on its own models and quota', async (t) => {
  const f = await fixture(t);
  const login = { provider: 'droid', droidProfile: 'alt' } as const;
  await f.allowOnly(login);
  f.host.readAltLogin = () =>
    Promise.resolve({
      readiness: 'ready',
      defaultModelId: 'standard',
      defaultCoreModelId: 'core',
      models: ['core-other', 'core', 'standard'].map((id) => ({
        id,
        displayName: `Model ${id}`,
        isCustom: false,
        provider: id === 'standard' ? 'anthropic' : 'factory',
      })),
    });
  const commands: Parameters<typeof f.host.create>[0][] = [];
  const { create } = f.host;
  f.host.create = (command, id, launch) => {
    commands.push(command);
    return create(command, id, launch);
  };
  const requireCurrent = () => undefined;
  const launcher = f.launcher();
  await launcher.start(f.input, requireCurrent);
  await assert.rejects(
    launcher.start({ ...f.input, kind: 'write', autonomy: 'high' }, requireCurrent),
    /only reads/,
  );
  assert.deepEqual(
    (await launcher.models(login, 'other')).models.map(({ id }) => id),
    ['core-other'],
  );
  // The user names a model as the app shows it, and Bot passes that on.
  const route = { login, modelId: 'model CORE' };
  await launcher.start({ ...f.input, kind: 'implement', autonomy: 'high', route }, requireCurrent);
  assert.deepEqual(
    commands.map(({ provider, droidProfile, modelId, autonomy }) => [
      provider,
      droidProfile,
      modelId,
      autonomy,
    ]),
    [
      ['droid', 'alt', 'core', 'off'],
      ['droid', 'alt', 'core', 'high'],
    ],
  );
  assert.deepEqual(Object.keys(f.service.readRecord().admission.admittedAt), [loginKey(login)]);
});

test('an Alt login Droid cannot open is skipped with its reason and leaves the others routable', async (t) => {
  const f = await fixture(t);
  await f.allowOnly(f.claude, { provider: 'droid', droidProfile: 'alt' });
  const message = 'Its login could not be read.';
  f.host.readAltLogin = () => Promise.resolve({ readiness: 'error', models: [], message });
  const { candidates, skipped } = await f.launcher().route(f.input, () => undefined);
  assert.deepEqual(
    candidates.map(({ login }) => login),
    [f.claude],
  );
  assert.equal(
    skipped.find(({ login }) => login.droidProfile === 'alt')?.reason,
    `Droid Alt is unavailable: ${message}`,
  );
});
