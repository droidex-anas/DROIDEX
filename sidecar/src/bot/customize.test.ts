import assert from 'node:assert/strict';
import { mkdir, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { BotDelegationUpdate } from './BotService.js';
import { setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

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
