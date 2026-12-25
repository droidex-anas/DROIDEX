import assert from 'node:assert/strict';
import { mkdir, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ProviderKind, ProviderStatus } from '@droidex/protocol';
import type { SessionManager } from '../SessionManager.js';
import type { BotDelegationUpdate } from './BotService.js';
import { setupWatchHarness, WRITER_CHAT, homeHostOf } from './watchesTestSupport.js';

test('the snapshot shows what each harness can run for Bot and where its quota stands', async (t) => {
  const { runtime } = await setupWatchHarness(t);
  const { customize, quota } = await runtime.snapshot();
  assert.deepEqual(customize[0]?.logins, [
    { login: { provider: 'codex' }, label: 'Codex', connected: true },
  ]);
  assert.deepEqual(customize[0].models, [
    { id: 'gpt-5', displayName: 'GPT-5', efforts: [], defaultEffort: 'medium' },
  ]);
  assert.deepEqual(
    quota.map(({ login, state, usedPercent }) => ({ login, state, usedPercent })),
    [{ login: { provider: 'codex' }, state: 'below', usedPercent: 5 }],
  );
});

test('a snapshot shows quota under the policy it returns, even one saved while usage was read', async (t) => {
  const { runtime, service, setOnLimitsRead } = await setupWatchHarness(t);
  const { revision, ...delegation } = service.snapshot().delegation;
  let saved: Promise<number> | undefined;
  setOnLimitsRead(async () => {
    saved ??= service.updateDelegation(revision, { ...delegation, quotaShare: 4 });
    await saved;
  });
  const snapshot = await runtime.snapshot();
  assert.equal(snapshot.delegation.quotaShare, 4);
  assert.equal(snapshot.seq, await saved);
  assert.deepEqual(
    snapshot.quota.map(({ state, usedPercent }) => ({ state, usedPercent })),
    [{ state: 'at-line', usedPercent: 5 }],
  );
});

test('what is used stays shown while a new reading cannot be had', async (t) => {
  const { runtime, host, limits } = await setupWatchHarness(t);
  const [row] = (await limits.read()).harnesses;
  const shownAs = async (reading: object) => {
    limits.read = () => Promise.resolve({ harnesses: [{ ...row, ...reading }] }) as never;
    const { quota } = await runtime.snapshot();
    return quota.map(({ state, usedPercent }) => ({ state, usedPercent }));
  };
  const window = { used_pct: 40, resets_at: null, pool: null };
  const old = { ...window, observedAt: Date.now() - 120_000 };
  const asBefore = [{ state: 'stale', usedPercent: 40 }];
  assert.deepEqual(await shownAs({ windows: [old] }), asBefore);
  assert.deepEqual(await shownAs({ windows: [] }), asBefore, 'its harness did not answer');
  assert.deepEqual(await shownAs({ windows: [], signed_in: false }), asBefore, 'it is offline');
  assert.deepEqual(await shownAs({ windows: [window] }), asBefore, 'it came without its time');

  const over = { ...window, used_pct: 90, resets_at: new Date(Date.now() - 1_000).toISOString() };
  assert.deepEqual(await shownAs({ windows: [window, over] }), asBefore, 'one has started over');

  const [status] = await host.host.catalog();
  const { quota } = await runtime.snapshot(Promise.resolve([{ ...status, readiness: 'error' }]));
  assert.deepEqual(quota, [], 'its harness dropped out');
  assert.deepEqual(await shownAs({ windows: [] }), asBefore, 'and is back without its usage');
});

test('taking a grant away waits on no harness or usage read', async (t) => {
  const { runtime, service, host, setOnLimitsRead } = await setupWatchHarness(t);
  const pin = { kind: 'review', modelId: 'gpt-5' } as const;
  const { revision, ...delegation } = service.snapshot().delegation;
  await runtime.updateDelegation(revision, { ...delegation, pins: [pin] });
  host.host.catalog = () => Promise.reject(new Error('The catalog is unavailable.'));
  setOnLimitsRead(() => new Promise(() => undefined));
  await runtime.updateDelegation(revision + 1, { ...delegation, logins: [], workspaces: [] });
  const saved = service.snapshot().delegation;
  assert.deepEqual([saved.logins, saved.pins, saved.workspaces], [[], [], []]);
});

test('a pin is refused when no account Bot may use offers its model', async (t) => {
  const { runtime, host, service } = await setupWatchHarness(t);
  const model = (id: string) => ({ id, displayName: id, isCustom: false });
  host.host.catalog = () =>
    Promise.resolve([
      { provider: 'codex', readiness: 'ready', models: [model('gpt-5')] },
      { provider: 'claude', readiness: 'ready', models: [model('opus')] },
      { provider: 'droid', readiness: 'ready', models: [model('glm-5')] },
    ]);
  // No chat is open on Alt, so only the list routing reads says what it offers.
  host.host.loginStatus = () => Promise.resolve({ readiness: 'ready', models: [] });
  host.host.readAltLogin = () => Promise.resolve({ readiness: 'ready', models: [model('glm-5')] });
  const { revision, ...delegation } = service.snapshot().delegation;
  const alt = { provider: 'droid', droidProfile: 'alt' } as const;
  const claudeOff = [{ login: { provider: 'claude' }, enabled: false } as const];
  const altOff = [...delegation.logins, { login: alt, enabled: false }];
  const refused: Partial<BotDelegationUpdate>[] = [
    { logins: claudeOff, pins: [{ kind: 'implement', modelId: 'opus' }] },
    { logins: altOff, pins: [{ kind: 'review', login: alt, modelId: 'glm-5' }] },
    { pins: [{ kind: 'implement', login: alt, modelId: 'opus' }] },
    { depthModels: [{ login: alt, depth: 'deep', modelId: 'opus' }] },
  ];
  for (const change of refused) {
    await assert.rejects(runtime.updateDelegation(revision, { ...delegation, ...change }), {
      code: 'invalid',
    });
  }
  await runtime.updateDelegation(revision, {
    ...delegation,
    pins: [
      { kind: 'review', modelId: 'opus' },
      { kind: 'investigate', login: alt, modelId: 'glm-5' },
      { kind: 'implement', modelId: 'gpt-5' },
    ],
    depthModels: [{ login: alt, depth: 'deep', modelId: 'glm-5' }],
  });

  // Once Alt cannot be read, only a new choice on it is refused, with the reason.
  const message = 'The login has expired.';
  host.host.readAltLogin = () => Promise.resolve({ readiness: 'error', models: [], message });
  const { revision: next, ...saved } = service.snapshot().delegation;
  const depthModels = [{ login: alt, depth: 'standard', modelId: 'glm-5' } as const];
  await assert.rejects(runtime.updateDelegation(next, { ...saved, depthModels }), /has expired/);
  await runtime.updateDelegation(next, { ...saved, quotaShare: 40 });
  await runtime.updateDelegation(next + 1, { ...saved, logins: altOff });
});

test('a new pin needs an account the user has not turned off, and a saved one never blocks turning it off', async (t) => {
  const { runtime, host, service } = await setupWatchHarness(t);
  const model = (id: string) => ({ id, displayName: id, isCustom: false });
  host.host.catalog = () =>
    Promise.resolve([
      { provider: 'codex', readiness: 'ready', models: [model('gpt-5')] },
      { provider: 'claude', readiness: 'ready', models: [model('opus')] },
    ]);
  const { revision, ...delegation } = service.snapshot().delegation;
  const login = { provider: 'claude' } as const;
  const off = [...delegation.logins, { login, enabled: false }];
  for (const pin of [{ modelId: 'opus' }, { login }, { login, modelId: 'opus' }]) {
    const pins = [{ kind: 'review' as const, ...pin }];
    await assert.rejects(runtime.updateDelegation(revision, { ...delegation, logins: off, pins }), {
      code: 'invalid',
    });
  }
  const pins = [{ kind: 'review' as const, login, modelId: 'opus' }];
  await runtime.updateDelegation(revision, { ...delegation, pins });
  await runtime.updateDelegation(revision + 1, { ...delegation, logins: off, pins });
  assert.deepEqual(service.snapshot().delegation.logins, off);
});

test('a delegation is refused whole, and an accepted one is saved with real folders, in Git or not', async (t) => {
  const { runtime, service, repo, dir } = await setupWatchHarness(t);
  const { revision, ...delegation } = service.snapshot().delegation;
  const codex = { provider: 'codex' } as const;
  const refused: [Partial<BotDelegationUpdate>, RegExp][] = [
    [{ workspaces: [repo, '/'] }, /holds DROIDEX's own data/],
    [{ workspaces: [repo, join(repo, 'src')] }, /inside the Git repository/],
    [{ workspaces: [join(repo, 'missing')] }, /no folder/],
    [{ logins: [...delegation.logins, ...delegation.logins] }, /each account once/],
    [{ pins: [{ kind: 'review', modelId: 'gpt-none' }] }, /not offered/],
    [
      { pins: [{ kind: 'review', login: codex, modelId: 'gpt-5', reasoningEffort: 'max' }] },
      /does not offer max/,
    ],
    [{ depthModels: [{ login: codex, depth: 'deep', modelId: 'gpt-none' }] }, /not offered/],
  ];
  await mkdir(join(repo, 'src'));
  const before = service.readRecord();
  for (const [change, reason] of refused) {
    await assert.rejects(runtime.updateDelegation(revision, { ...delegation, ...change }), reason);
  }
  assert.deepEqual(service.readRecord(), before);

  const link = join(dir, 'linked');
  await symlink(repo, link);
  await runtime.updateDelegation(revision, { ...delegation, workspaces: [link, repo, dir] });
  assert.deepEqual(service.snapshot().delegation.workspaces, [repo, await realpath(dir)]);
});

test('revoking a workspace ends its child’s turn at once and refuses its next step', async (t) => {
  const { runtime, service, reserveChild, host } = await setupWatchHarness(t);
  await reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  const report = runtime.serve(WRITER_CHAT, 'writer').handlers.report;
  assert.ok(report);
  const interrupted: string[] = [];
  host.host.interrupt = (id) => {
    interrupted.push(id);
    return Promise.resolve();
  };
  const { revision, ...delegation } = service.snapshot().delegation;
  await runtime.updateDelegation(revision, { ...delegation, workspaces: [] });
  assert.deepEqual(interrupted, [WRITER_CHAT]);
  await assert.rejects(
    async () => report({ status: 'done', summary: 'Done.', next: 'Merge.' }),
    /no longer has an active assignment/,
  );
});

test('what Bot may use is read without waiting for a harness that failed to answer', async () => {
  const asked: ProviderKind[] = [];
  const model = (id: string, isCustom: boolean) => ({ id, displayName: id, isCustom });
  const droid = { provider: 'droid', readiness: 'unauthenticated' } as const;
  const codex: ProviderStatus = { provider: 'codex', readiness: 'error', models: [] };
  const host = homeHostOf({
    whenHarnessChecked: (provider: ProviderKind) => {
      asked.push(provider);
      return provider === 'codex' ? new Promise(() => undefined) : Promise.resolve();
    },
    chatProviderCatalog: () =>
      Promise.resolve([
        codex,
        { ...droid, models: [model('glm', false), model('custom:own', true)] },
      ]),
  } as unknown as SessionManager);
  // A Bot chat on Droid loads none of the login's custom models.
  assert.deepEqual(await host.catalog(), [codex, { ...droid, models: [model('glm', false)] }]);
  assert.deepEqual(asked, ['droid', 'claude', 'codex', 'devin', 'opencode']);
});
