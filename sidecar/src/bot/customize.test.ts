import assert from 'node:assert/strict';
import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ProviderKind, ProviderStatus } from '@droidex/protocol';
import type { SessionManager } from '../SessionManager.js';
import { sessionManagerHomeHost } from './BotRuntime.js';
import type { BotDelegationUpdate } from './BotService.js';
import { setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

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

test('a pin is refused when no account that offers its model could launch that child', async (t) => {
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
  const logins = [...delegation.logins, { login: alt, enabled: true }];
  const refused: Partial<BotDelegationUpdate>[] = [
    { pins: [{ kind: 'implement', modelId: 'opus' }] },
    { pins: [{ kind: 'review', login: alt, modelId: 'glm-5' }] },
    { logins, pins: [{ kind: 'implement', login: alt, modelId: 'glm-5' }] },
    { logins, depthModels: [{ login: alt, depth: 'deep', modelId: 'opus' }] },
  ];
  for (const change of refused) {
    await assert.rejects(runtime.updateDelegation(revision, { ...delegation, ...change }), {
      code: 'invalid',
    });
  }
  await runtime.updateDelegation(revision, {
    ...delegation,
    logins: [...logins, { login: { provider: 'claude' }, enabled: true }],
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
  await runtime.updateDelegation(next + 1, { ...saved, logins: delegation.logins });
});

test('a new pin needs an account the same delegation lets Bot use, and a saved one never blocks turning it off', async (t) => {
  const { runtime, host, service } = await setupWatchHarness(t);
  const model = (id: string) => ({ id, displayName: id, isCustom: false });
  host.host.catalog = () =>
    Promise.resolve([
      { provider: 'codex', readiness: 'ready', models: [model('gpt-5')] },
      { provider: 'claude', readiness: 'ready', models: [model('opus')] },
    ]);
  const { revision, ...delegation } = service.snapshot().delegation;
  const login = { provider: 'claude' } as const;
  const [codex] = delegation.logins;
  assert.ok(codex);
  const off = [codex, { login, enabled: false }];
  for (const logins of [[codex], off]) {
    for (const pin of [{ modelId: 'opus' }, { login }, { login, modelId: 'opus' }]) {
      const pins = [{ kind: 'review' as const, ...pin }];
      await assert.rejects(runtime.updateDelegation(revision, { ...delegation, logins, pins }), {
        code: 'invalid',
      });
    }
  }
  const pins = [{ kind: 'review' as const, login, modelId: 'opus' }];
  const on = [codex, { login, enabled: true }];
  await runtime.updateDelegation(revision, { ...delegation, logins: on, pins });
  await runtime.updateDelegation(revision + 1, { ...delegation, logins: off, pins });
  assert.deepEqual(service.snapshot().delegation.logins, off);
});

test('a Claude Code writer is never offered while the launcher cannot run one', async (t) => {
  const { runtime, host, service } = await setupWatchHarness(t);
  host.host.catalog = () =>
    Promise.resolve([{ provider: 'claude', readiness: 'ready', models: [] }]);
  const { revision, ...delegation } = service.snapshot().delegation;
  await runtime.updateDelegation(revision, { ...delegation, claudeShell: true });
  const { customize } = await runtime.snapshot();
  assert.deepEqual(
    customize[0]?.roles.map(({ role, proven }) => [role, proven]),
    [
      ['home', true],
      ['reader', true],
      ['writer', false],
    ],
  );
  await assert.rejects(
    runtime.updateDelegation(revision + 1, {
      ...delegation,
      pins: [{ kind: 'implement', login: { provider: 'claude' } }],
    }),
    /Claude Code cannot run a Bot writer yet/,
  );
});

test('a delegation is refused whole, and an accepted one is saved with real checkout roots', async (t) => {
  const { runtime, service, repo, dir } = await setupWatchHarness(t);
  const { revision, ...delegation } = service.snapshot().delegation;
  const codex = { provider: 'codex' } as const;
  const refused: [Partial<BotDelegationUpdate>, RegExp][] = [
    [{ workspaces: [repo, dir] }, /not the root of a Git checkout/],
    [{ workspaces: [join(repo, 'missing')] }, /not the root of a Git checkout/],
    [{ logins: [...delegation.logins, ...delegation.logins] }, /each account once/],
    [{ pins: [{ kind: 'review', modelId: 'gpt-none' }] }, /not offered/],
    [
      { pins: [{ kind: 'review', login: codex, modelId: 'gpt-5', reasoningEffort: 'max' }] },
      /does not offer max/,
    ],
    [{ depthModels: [{ login: codex, depth: 'deep', modelId: 'gpt-none' }] }, /not offered/],
  ];
  const before = service.readRecord();
  for (const [change, reason] of refused) {
    await assert.rejects(runtime.updateDelegation(revision, { ...delegation, ...change }), reason);
  }
  assert.deepEqual(service.readRecord(), before);

  const link = join(dir, 'linked');
  await symlink(repo, link);
  await runtime.updateDelegation(revision, { ...delegation, workspaces: [link, repo] });
  assert.deepEqual(service.snapshot().delegation.workspaces, [repo]);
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

test('a harness that failed to answer is asked again without holding up what Bot reads', async () => {
  const asked: ProviderKind[] = [];
  const statuses: ProviderStatus[] = [{ provider: 'codex', readiness: 'error', models: [] }];
  const host = sessionManagerHomeHost({
    whenHarnessChecked: (provider: ProviderKind) => {
      asked.push(provider);
      return provider === 'codex' ? new Promise(() => undefined) : Promise.resolve();
    },
    chatProviderCatalog: () => Promise.resolve(statuses),
  } as unknown as SessionManager);
  assert.deepEqual(await host.catalog(), statuses);
  assert.deepEqual(asked, ['codex', 'claude', 'droid']);
});
