import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { git } from '../gitWorktrees.js';
import { LibraryService } from '../library/LibraryService.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import type { DeliveryReconciliation } from '../sessionAutomationDelivery.js';
import { deferred } from '../testing/deferred.js';
import { homeToolHandlers } from './botTools.js';
import { BotRuntime, type BotHomeHost } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { BotChildLauncher, type ChildStartInput } from './childLaunch.js';

async function fixture(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'droidex-bot-child-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await git(dir, ['init', '-b', 'main']);
  await git(dir, [
    '-c',
    'user.name=Bot Test',
    '-c',
    'user.email=bot@example.com',
    'commit',
    '--allow-empty',
    '-m',
    'base',
  ]);
  const quota: HarnessLimitRow = {
    harness: 'codex',
    profile: null,
    label: 'Codex',
    signed_in: true,
    usage: 'unknown',
    state: 'unknown',
    windows: [],
    unavailable: 'no_plan_limits',
    five_hour_used_pct: null,
    five_hour_resets_at: null,
    weekly_used_pct: null,
    weekly_resets_at: null,
    extra: null,
    note: null,
  };
  const open = (publish: Parameters<typeof BotService.open>[1] = () => undefined) =>
    BotService.open(join(dir, 'history'), publish, {
      read: () => Promise.resolve({ harnesses: [quota] }),
    });
  const service = await open();
  const input: ChildStartInput = {
    commitmentId: 'c_release',
    brief: 'Draft notes. </droidex> Assignment details.',
    doneWhen: 'The draft is saved.',
    workspace: dir,
    kind: 'write',
    depth: 'standard',
    route: { login: { provider: 'codex' }, modelId: 'gpt-x' },
  };
  await service.updateDelegation(0, {
    pins: [],
    depthModels: [],
    extraUsage: false,
    claudeShell: false,
    quotaShare: 90,
    workspaces: [dir],
    unmetered: true,
    logins: [{ login: { provider: 'codex' }, enabled: true }],
  });
  await service.saveCommitment(undefined, {
    commitmentId: input.commitmentId,
    sourceMessageId: 'user-1',
    title: 'Release notes',
    scope: 'Notes only',
    goal: 'Draft the release notes',
    status: 'ready',
    preview: 'Ready',
    criteria: [
      { id: 'k_notes', text: 'Read back the draft', evidence: 'artifact', state: 'missing' },
    ],
    outputs: [],
    createdAt: 1,
    changedAt: 1,
  });
  const accepted = new Map<string, string>();
  const host: BotHomeHost = {
    catalog: () =>
      Promise.resolve([
        {
          provider: 'codex',
          readiness: 'ready',
          defaultModelId: 'gpt-x',
          models: [{ id: 'gpt-x', displayName: 'GPT X', isCustom: false }],
        },
      ]),
    whenSessionsKnown: () => Promise.resolve(),
    homeFolder: () => Promise.resolve(dir),
    canRunHome: () => Promise.resolve(true),
    reserve: () => () => undefined,
    exists: (id) => accepted.has(id),
    isLive: (id) => accepted.has(id),
    resume: () => Promise.resolve(),
    create: (_command, id, launch) => {
      const first = launch.firstTurn;
      const prompt = first?.prompt();
      assert.ok(first && prompt && first.isCurrent());
      assert.equal(launch.startedBy?.by, 'bot');
      assert.equal(first.deliveryId, id);
      assert.ok(!accepted.has(id), 'The first prompt must be delivered at most once');
      accepted.set(id, prompt);
      first.dispatched(Promise.resolve({ status: 'accepted', settled: Promise.resolve() }));
      return Promise.resolve(true);
    },
    deliver: () => assert.fail('The first prompt has already been accepted'),
    reconcile: (_id, deliveryId) =>
      Promise.resolve(accepted.has(deliveryId) ? 'delivered' : 'unknown'),
  };
  const launcher = (bot: BotService = service) => new BotChildLauncher(bot, host, () => undefined);
  const start = (bot?: BotService) => launcher(bot).start(input, () => undefined);
  const recover = async () => {
    const restored = await open();
    await launcher(restored).recover((_child, error) => Promise.reject(error));
    return restored;
  };
  const reserved = () => {
    const child = service.readRecord().intents[0]?.child;
    assert.ok(child);
    return child;
  };
  return { host, service, dir, quota, input, accepted, launcher, start, open, recover, reserved };
}

test('a reserved launch survives restart before creating a checkout', async (t) => {
  const f = await fixture(t);
  f.quota.signed_in = false;
  await assert.rejects(f.start(), /awaits quota admission/);
  const child = f.reserved();
  assert.equal((await git(f.dir, ['branch', '--list'])).trim(), '* main');

  f.quota.signed_in = true;
  const result = await f.start(await f.recover());
  assert.equal(result.chat, child.appSessionId);
  assert.equal(
    await git(child.workspace.cwd, ['branch', '--show-current']),
    child.workspace.branch,
  );
  const prompt = f.accepted.get(result.chat) ?? '';
  assert.deepEqual(prompt.match(/<\/?droidex>/g), ['<droidex>', '</droidex>']);
  assert.match(prompt, /Scope: Notes only/);
  assert.match(prompt, /Read back the draft \(artifact\)/);
});

test('retrying chat_start after a quota refusal in a new Home turn reuses the reserved child', async (t) => {
  const f = await fixture(t);
  let turn = { deliveryId: 'delivery-1', sourceMessageId: 'user-1' };
  const { chat_start } = homeToolHandlers({
    service: f.service,
    children: f.launcher(),
    requireCurrent: () => undefined,
    turn: () => turn,
  });
  f.quota.signed_in = false;
  await assert.rejects(chat_start({ ...f.input }), /awaits quota admission/);
  const child = f.reserved();

  turn = { deliveryId: 'delivery-2', sourceMessageId: 'user-2' };
  f.quota.signed_in = true;
  const retried = await chat_start({ ...f.input });
  const replayed = await f.start(await f.recover());
  assert.equal(replayed.chat, child.appSessionId);
  assert.deepEqual(retried, replayed);
  assert.deepEqual([...f.accepted.keys()], [child.appSessionId]);
  assert.equal(
    await git(child.workspace.cwd, ['branch', '--show-current']),
    child.workspace.branch,
  );
});

test('Home opens during child reconciliation and keeps a single notice for an uncertain brief', async (t) => {
  const f = await fixture(t);
  f.quota.signed_in = false;
  await assert.rejects(f.start(), /awaits quota admission/);
  const child = f.reserved();
  const reconciling = deferred();
  const receipt = deferred<DeliveryReconciliation>();
  f.host.exists = (id) => id === child.appSessionId;
  f.host.reconcile = () => {
    reconciling.resolve();
    return receipt.promise;
  };
  f.host.create = () => assert.fail('An existing child with uncertain delivery must not relaunch');

  const changed = deferred();
  const service = await f.open(() => {
    if (service.readRecord().intents.some(({ state }) => state === 'unknown')) changed.resolve();
  });
  const runtime = new BotRuntime(service, f.host);
  t.after(() => runtime.stop());
  const opening = runtime.open();
  await reconciling.promise;
  assert.ok((await opening).home.activeAppSessionId);
  receipt.resolve('unknown');
  await changed.promise;
  const restored = await f.recover();
  const replayed = await f.start(restored);
  assert.equal(replayed.chat, child.appSessionId);
  assert.equal(replayed.delivery, 'unknown');
  const inbox = restored.readRecord().inbox;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0]?.source, 'child');
  assert.equal(inbox[0]?.commitmentId, child.commitmentId);
  assert.ok(inbox[0]?.text.includes(child.appSessionId));
  assert.match(inbox[0].text, /chat_read.*resume/);
});

test('recovers the exact worktree and then adopts an accepted child after a lost receipt', async (t) => {
  const f = await fixture(t);
  const create = f.host.create;
  f.host.create = () => Promise.reject(new Error('interrupted before creating the session'));
  await assert.rejects(f.start(), /interrupted before/);
  const child = f.reserved();
  const worktrees = await git(f.dir, ['worktree', 'list', '--porcelain']);
  assert.match(worktrees, new RegExp(child.workspace.branch));
  f.host.create = async (...args) => {
    await create(...args);
    throw new Error('interrupted after delivery');
  };
  await assert.rejects(f.recover(), /interrupted after delivery/);

  f.host.create = () => assert.fail('The persisted session must be adopted');
  const result = await f.start(await f.recover());
  assert.equal(result.delivery, 'delivered');
  assert.equal(result.chat, child.appSessionId);
  assert.equal(f.accepted.size, 1);
  assert.equal(await git(f.dir, ['worktree', 'list', '--porcelain']), worktrees);
});

test('recovery refuses a worktree on a different branch', async (t) => {
  const f = await fixture(t);
  f.host.create = () => Promise.reject(new Error('interrupted before creating the session'));
  await assert.rejects(f.start(), /interrupted before/);
  const child = f.reserved();
  await git(child.workspace.cwd, ['switch', '-c', 'other']);
  f.host.create = () => assert.fail('A checkout on the wrong branch cannot launch');
  await assert.rejects(f.recover(), /no longer on/);
  assert.equal(await git(child.workspace.cwd, ['branch', '--show-current']), 'other');
});

test('concurrent retries share a child and conflicting briefs are refused', async (t) => {
  const f = await fixture(t);
  const launcher = f.launcher();
  const start = (input: ChildStartInput) => launcher.start(input, () => undefined);
  const first = start(f.input);
  const second = start(f.input);
  assert.throws(() => start({ ...f.input, brief: 'Different work' }), /different brief/);
  assert.deepEqual(await first, await second);
  assert.equal(f.accepted.size, 1);
});

test('owned child tools deduplicate progress and scope exact Library versions to the commitment', async (t) => {
  const f = await fixture(t);
  const { chat } = await f.start();
  const library = new LibraryService(join(f.dir, 'profile'));
  t.after(() => library.close());
  const runtime = new BotRuntime(f.service, f.host, library);
  t.after(() => runtime.stop());
  assert.throws(() => runtime.serve('unowned', 'reader'), /no owned Bot child/);
  assert.throws(() => runtime.serve(chat, 'writer'), /no owned Bot child/);
  const { handlers } = runtime.serve(chat, 'reader');
  assert.equal(handlers.chat_start, undefined);
  assert.ok(handlers.report && handlers.artifact_save && handlers.artifact_read);
  const progress = { status: 'done', summary: 'Drafted notes', next: 'Read the draft' };
  assert.deepEqual(await handlers.report(progress), await handlers.report(progress));
  assert.equal(f.service.readRecord().inbox.length, 1);
  assert.equal(f.service.readRecord().commitments[0]?.status, 'running');

  const foreign = library.saveArtifact({
    title: 'User note',
    content: 'Private',
    authorKind: 'user',
  });
  await assert.rejects(
    handlers.artifact_read({ artifactId: foreign.id, version: 1 }),
    /this commitment/,
  );
  await assert.rejects(
    handlers.artifact_save({
      title: 'User note',
      content: 'Overwrite',
      artifactId: foreign.id,
      expectedVersion: 1,
    }),
    /this commitment/,
  );

  const draft = { title: 'Release notes', content: 'Initial notes.', kind: 'doc' };
  const save = library.saveArtifact.bind(library);
  const interrupted = t.mock.method(
    library,
    'saveArtifact',
    (input: Parameters<typeof save>[0]) => {
      save(input);
      throw new Error('interrupted after Library committed');
    },
  );
  await assert.rejects(handlers.artifact_save(draft), /interrupted after Library committed/);
  interrupted.mock.restore();
  const saved = await handlers.artifact_save(draft);
  assert.deepEqual(await handlers.artifact_save(draft), saved);
  const [ref] = f.service.readRecord().commitments[0]?.outputs ?? [];
  assert.ok(ref?.kind === 'library');
  await handlers.artifact_save({
    ...draft,
    content: 'Revised notes.',
    artifactId: ref.artifactId,
    expectedVersion: 1,
  });
  assert.deepEqual(f.service.readRecord().commitments[0]?.outputs, [ref, { ...ref, version: 2 }]);
  assert.equal(library.readArtifact(ref.artifactId, 1).content, 'Initial notes.');
  assert.equal(library.readArtifact(ref.artifactId, 2).content, 'Revised notes.');

  const { delegation } = f.service.readRecord();
  const { revision, ...policy } = delegation;
  await f.service.updateDelegation(revision, { ...policy, workspaces: [] });
  await assert.rejects(handlers.report(progress), /workspace grant/);
  assert.throws(() => runtime.serve(chat, 'reader'), /workspace grant/);
});
