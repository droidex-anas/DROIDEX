import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { git } from '../gitWorktrees.js';
import { LibraryService } from '../library/LibraryService.js';
import { STANDARD_POOL } from '../providers/droid/factoryUsage.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import type { DeliveryReconciliation } from '../sessionAutomationDelivery.js';
import { deferred } from '../testing/deferred.js';
import { botToolSet } from './botMcpServer.js';
import { homeToolHandlers } from './botTools.js';
import { BotRuntime } from './BotRuntime.js';
import { DROID_CORE_POOL } from './BotService.js';
import { BotChildLauncher, type ChildStartInput } from './childLaunch.js';
import { fixture, noPrs, onlyLogins } from './childLaunchTestSupport.js';

async function routingFixture(t: TestContext) {
  const f = await fixture(t);
  const codex = (await f.host.catalog())[0];
  const claude = { provider: 'claude' } as const;
  f.host.catalog = () =>
    Promise.resolve([
      codex,
      {
        ...claude,
        readiness: 'ready',
        defaultModelId: 'sonnet',
        models: [
          { id: 'sonnet', displayName: 'Sonnet', isCustom: false },
          {
            id: 'opus',
            displayName: 'Opus',
            isCustom: false,
            defaultReasoningEffort: 'medium',
            supportedReasoningEfforts: ['low', 'medium', 'high', 'max'],
          },
        ],
      },
    ]);
  const delegation = async (
    patch: Partial<Omit<ReturnType<typeof f.service.readRecord>['delegation'], 'revision'>>,
  ) => {
    const { revision, ...current } = f.service.readRecord().delegation;
    await f.service.updateDelegation(revision, { ...current, ...patch });
  };
  await delegation({
    depthModels: [{ login: claude, depth: 'deep', modelId: 'opus' }],
  });
  const claudeQuota: HarnessLimitRow = {
    ...f.quota,
    harness: 'claude',
    label: 'Claude Code',
    unavailable: undefined,
    observedAt: Date.now(),
    windows: [
      {
        pool: null,
        window: 'five_hour',
        used_pct: 10,
        resets_at: new Date(Date.now() + 60_000).toISOString(),
      },
    ],
  };
  f.rows.push(claudeQuota);
  const input: ChildStartInput = { ...f.input, route: 'auto', depth: 'deep' };
  return { ...f, delegation, input };
}

async function droidRoutingFixture(t: TestContext) {
  const f = await routingFixture(t);
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(Date.now());
  const droid = { provider: 'droid' } as const;
  const catalog = await f.host.catalog();
  f.host.catalog = () =>
    Promise.resolve([
      ...catalog,
      {
        ...droid,
        readiness: 'ready',
        defaultModelId: 'standard',
        models: [
          { id: 'standard', displayName: 'Standard', isCustom: false },
          { id: 'core', displayName: 'Core', isCustom: false, provider: 'factory' },
        ],
      },
    ]);
  await f.delegation({ logins: onlyLogins(droid) });
  const reset = new Date(Date.now() + 60_000).toISOString();
  const quota: HarnessLimitRow = {
    ...f.quota,
    harness: 'droid',
    profile: 'main',
    unavailable: undefined,
    afterStandard: 'droid_core',
    observedAt: Date.now(),
    windows: [
      { pool: STANDARD_POOL, window: 'five_hour', used_pct: 98, resets_at: reset },
      { pool: DROID_CORE_POOL, window: 'five_hour', used_pct: 10, resets_at: reset },
    ],
  };
  f.rows.push(quota);
  return { ...f, droid, droidQuota: quota };
}

test('a queued Droid Core launch recovers on its saved pool when catalog metadata changes', async (t) => {
  const f = await droidRoutingFixture(t);
  const resume = f.holdBeforeWorktree();
  await assert.rejects(
    f.launcher().start(f.input, () => undefined),
    /interrupted before creating the worktree/,
  );
  resume();
  const reserved = f.reserved();
  assert.equal(reserved.settings.modelId, 'core');
  assert.deepEqual(reserved.settings.login, f.droid);
  t.mock.timers.tick(1_000);
  f.droidQuota.observedAt = Date.now();
  const catalog = await f.host.catalog();
  f.host.catalog = () =>
    Promise.resolve(
      catalog.map((entry) => ({
        ...entry,
        models: entry.models.map((model) =>
          model.id === 'core' ? { ...model, provider: undefined } : model,
        ),
      })),
    );
  const create = f.host.create;
  f.host.create = (command, ...rest) => {
    assert.equal(command.modelId, 'core');
    return create(command, ...rest);
  };
  const recovered = await f.recover();
  assert.deepEqual([...f.accepted.keys()], [reserved.appSessionId]);
  assert.equal(recovered.readRecord().admission.admittedAt.droid?.at(-1), Date.now());
});

test('a reserved child still accepts its first turn after Home ends and unrelated policy changes', async (t) => {
  const f = await routingFixture(t);
  const creating = deferred();
  const accept = deferred();
  const create = f.host.create;
  f.host.create = async (command, id, launch) => {
    creating.resolve();
    await accept.promise;
    assert.ok(launch.firstTurn);
    if (!launch.firstTurn.isCurrent()) {
      launch.firstTurn.dispatched(Promise.resolve({ status: 'cancelled' }));
      return true;
    }
    return create(command, id, launch);
  };
  let homeCurrent = true;
  const started = f.launcher().start(f.input, () => {
    assert.ok(homeCurrent, 'Home turn ended');
  });
  await creating.promise;
  await f.delegation({ quotaShare: 85 });
  homeCurrent = false;
  accept.resolve();
  assert.equal((await started).delivery, 'delivered');
  assert.equal(f.accepted.size, 1);
});

test('an update that changes their tools closes the children, and Home hears of each once', async (t) => {
  const f = await fixture(t);
  const { chat } = await f.start();
  await f.service.idle();
  const path = join(f.dir, 'history', 'bot', 'bot.json');
  const saved = await readFile(path, 'utf8');
  await writeFile(path, saved.replaceAll(botToolSet('reader'), 'reader-00000000'));
  const updated = await f.open();
  await updated.retireChildren();
  await updated.retireChildren();
  const { inbox, intents } = updated.readRecord();
  assert.equal(intents.find(({ child }) => child?.appSessionId === chat)?.state, 'cancelled');
  assert.equal(inbox.filter(({ text }) => /was updated/.test(text)).length, 1);
});

test('a record with a line-up still loads, and Home hears once what did not start', async (t) => {
  const f = await fixture(t);
  const { chat } = await f.start();
  await f.service.idle();
  const path = join(f.dir, 'history', 'bot', 'bot.json');
  const saved = JSON.parse(await readFile(path, 'utf8')) as {
    bot: { lineup?: object[]; intents: { child: object }[] };
  };
  const { brief, commitmentId, doneWhen, kind, depth, workspace } = f.input;
  const input = { brief, commitmentId, doneWhen, kind, depth, workspace, route: 'auto' };
  saved.bot.lineup = [
    { chat: randomUUID(), input: { ...input, title: 'Check the notes' }, after: [chat] },
  ];
  Object.assign(saved.bot.intents[0].child, { after: [randomUUID()] });
  await writeFile(path, JSON.stringify(saved));

  const updated = await f.open();
  await updated.retireChildren();
  await updated.retireChildren();
  const { inbox, lineup } = updated.readRecord();
  assert.equal(lineup, undefined);
  assert.equal(
    inbox.filter(({ text }) => /Not started: Check the notes \(c_release\)\./.test(text)).length,
    1,
  );
});

test('a writer goes on in the files of the one before it, once that is done', async (t) => {
  const f = await fixture(t);
  // Outside Git, both work in the folder itself.
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'bot-writers-')));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const start = (brief: string) =>
    f.launcher().start({ ...f.input, kind: 'implement', workspace, brief }, () => undefined);
  const { chat } = await start('Build');
  await assert.rejects(start('Polish'), /would overwrite each other's files/);
  const runtime = new BotRuntime(f.service, f.host);
  t.after(() => runtime.stop());
  await runtime
    .serve(chat, 'writer')
    .handlers.report?.({ status: 'done', summary: 'Built.', next: 'Polish it.' });
  await start('Polish');
  assert.deepEqual(f.stopped, [chat]);
});

test('Home opens during child reconciliation and keeps a single notice for an uncertain brief', async (t) => {
  const f = await fixture(t);
  const resume = f.holdBeforeWorktree();
  await assert.rejects(f.start(), /interrupted before creating the worktree/);
  resume();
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
  assert.match(inbox[0].text, /chat_read/);
  assert.match(inbox[0].text, /chat_stop/);
  assert.doesNotMatch(inbox[0].text, /chat_message|resume that assignment/);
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

test('a child cut short before its brief was sent is opened again under its id', async (t) => {
  const f = await fixture(t);
  const release = f.holdBeforeWorktree();
  await assert.rejects(f.start(), /interrupted before creating the worktree/);
  release();
  // Its row was saved, but the harness never had a prompt, so there is no conversation to resume.
  f.host.exists = () => true;
  f.host.reconcile = () => Promise.resolve('not-delivered');
  await f.recover();
  assert.deepEqual([...f.accepted.keys()], [f.reserved().appSessionId]);
});

test('a writer that replaces a stopped one goes on in its worktree, with what it did not commit', async (t) => {
  const f = await fixture(t);
  const origin = join(f.dir, 'origin.git');
  await git(f.dir, ['clone', '--bare', f.dir, origin]);
  await git(f.dir, ['remote', 'add', 'origin', origin]);
  const launcher = new BotChildLauncher(f.service, f.host, () => undefined, {
    ...noPrs,
    isProtected: () => Promise.resolve(false),
  });
  const input: ChildStartInput = { ...f.input, kind: 'implement' };
  const first = await launcher.start(input, () => undefined);
  const left = f.reserved().workspace;
  await writeFile(join(left.cwd, 'half-done.md'), 'Half done.');
  const next = { ...input, brief: 'Finish the notes.', from: left.branch, continue: true };

  await assert.rejects(
    launcher.start(next, () => undefined),
    /already owns branch/,
  );
  await launcher.stop(first.chat, () => undefined);
  const second = await launcher.start(next, () => undefined);
  assert.notEqual(second.chat, first.chat);
  const child = f.service
    .readRecord()
    .intents.find((intent) => intent.child?.appSessionId === second.chat)?.child;
  assert.deepEqual(child?.workspace, left);
  assert.equal(await readFile(join(left.cwd, 'half-done.md'), 'utf8'), 'Half done.');
  assert.match(f.accepted.get(second.chat) ?? '', /changes it did not commit/);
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

test('concurrent retries share a child, and other work on the commitment waits until it is done', async (t) => {
  const f = await fixture(t);
  const launcher = f.launcher();
  const start = (input: ChildStartInput) => launcher.start(input, () => undefined);
  const [first, second] = await Promise.all([start(f.input), start(f.input)]);
  assert.deepEqual(first, second);
  const other = { ...f.input, brief: 'Different work' };
  await assert.rejects(start(other), /has this commitment and is not done/);
  assert.equal(f.accepted.size, 1);

  const runtime = new BotRuntime(f.service, f.host);
  t.after(() => runtime.stop());
  await runtime
    .serve(first.chat, 'reader')
    .handlers.report?.({ status: 'done', summary: 'Drafted.', next: 'Read it.' });
  const message = { actionId: 'chat_message:more', fingerprint: 'more' };
  await f.service.reserveEffect(message, { chat: first.chat });
  await assert.rejects(start(other), /has this commitment and is not done/);
  await f.service.recordEffect(message, 'queued', 'not-delivered');
  assert.notEqual((await start(other)).chat, first.chat);
  assert.equal(f.accepted.size, 2);
});

test('two agents asked for at once on one job start one', async (t) => {
  const f = await fixture(t);
  const launcher = f.launcher();
  const outcomes = await Promise.allSettled(
    ['One part', 'Another part'].map((brief) =>
      launcher.start({ ...f.input, brief }, () => undefined),
    ),
  );
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  const refused = outcomes.find((outcome) => outcome.status === 'rejected');
  assert.match(String(refused?.reason), /has this commitment and is not done/);
  assert.equal(f.accepted.size, 1);
});

test('two jobs for one issue, started at once, end in one writer', async (t) => {
  const f = await fixture(t);
  const launcher = new BotChildLauncher(f.service, f.host, () => undefined, {
    ...noPrs,
    fixOf: () => Promise.resolve(undefined),
  });
  const [job] = f.service.readRecord().commitments;
  const jobs = ['Fix https://github.com/Acme/App/issues/12', 'Settle acme/app#12 for good'];
  for (const [index, goal] of jobs.entries())
    await f.service.saveCommitment(undefined, { ...job, commitmentId: `c_${String(index)}`, goal });

  const outcomes = await Promise.allSettled(
    jobs.map((_, index) =>
      launcher.start(
        { ...f.input, commitmentId: `c_${String(index)}`, kind: 'implement' },
        () => undefined,
      ),
    ),
  );
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  const refused = outcomes.find((outcome) => outcome.status === 'rejected');
  assert.match(String(refused?.reason), /already works on acme\/app#12/);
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
    /saved no version 1/,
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
  const read = async (artifactId: string, version: number) =>
    ((await handlers.artifact_read?.({ artifactId, version })) as { content: string }).content;
  assert.equal(await read(ref.artifactId, 1), 'Initial notes.');
  assert.equal(await read(ref.artifactId, 2), 'Revised notes.');
  await assert.rejects(read(foreign.id, 1), /saved no version 1/);
  // Its name says nothing of what it holds.
  const proof = { title: 'push proof (HEAD vs origin)', content: 'c286db5', kind: 'file' };
  const { artifactId, version } = (await handlers.artifact_save(proof)) as typeof ref;
  assert.equal(await read(artifactId, version), 'c286db5');

  const { delegation } = f.service.readRecord();
  const { revision, ...policy } = delegation;
  await f.service.updateDelegation(revision, { ...policy, workspaces: [] });
  await assert.rejects(handlers.report(progress), /workspace grant/);
  assert.throws(() => runtime.serve(chat, 'reader'), /workspace grant/);
});

test('chat_read gives the inputs that retry a reserved launch, and chat_stop ends it with all it asked', async (t) => {
  const f = await fixture(t);
  let turn = { deliveryId: 'delivery-1', sourceMessageId: 'user-1', memoryRevision: 0 };
  const handlers = homeToolHandlers({
    service: f.service,
    children: f.launcher(),
    host: f.host,
    requireCurrent: () => undefined,
    turn: () => turn,
  });
  const runtime = new BotRuntime(f.service, f.host);
  t.after(() => runtime.stop());

  const resume = f.holdBeforeWorktree();
  await assert.rejects(
    handlers.chat_start({ ...f.input }),
    /interrupted before creating the worktree/,
  );
  resume();
  const child = f.reserved();

  const readQueued = (await handlers.chat_read({ chat: child.appSessionId })) as Record<
    string,
    unknown
  >;
  assert.equal(readQueued.chat, child.appSessionId);
  const { brief, depth, doneWhen, route } = f.input;
  assert.deepEqual(readQueued.start, { autonomy: 'off', brief, depth, doneWhen, route });
  assert.equal(readQueued.workspace, f.input.workspace);
  assert.equal(readQueued.delivery, 'queued');

  turn = { deliveryId: 'delivery-2', sourceMessageId: 'user-2', memoryRevision: 0 };
  f.quota.signed_in = true;
  // Retrying with the exact reserved inputs from chat_read launches the reserved child.
  const retried = await handlers.chat_start({
    commitmentId: readQueued.commitmentId,
    workspace: readQueued.workspace,
    kind: readQueued.kind,
    ...(readQueued.start as object),
  });
  assert.equal((retried as { chat: string }).chat, child.appSessionId);
  assert.equal(f.accepted.size, 1);

  // Open a pending child decision so we verify chat_stop expires it and revokes the child binding.
  await f.service.openDecision({
    id: 'd_child_gate',
    commitmentId: child.commitmentId,
    bindingEpoch: child.epoch,
    subject: {
      kind: 'gate-request',
      chat: child.appSessionId,
      toolCallId: 'd_child_gate',
      action: 'git push',
      reason: 'It is green',
    },
  });
  const stopped = (await handlers.chat_stop({ chat: child.appSessionId })) as {
    chat: string;
    delivery: string;
    stopped: boolean;
  };
  assert.deepEqual(stopped, { chat: child.appSessionId, delivery: 'cancelled', stopped: true });
  assert.deepEqual(f.stopped, [child.appSessionId]);
  assert.equal(f.service.readRecord().decisions[0]?.state, 'expired');
  assert.equal(f.service.readRecord().commitments[0]?.preview, 'An agent was stopped.');
  assert.throws(() => runtime.serve(child.appSessionId, 'reader'), /no longer active/);
});

test('recovery isolates a failing blocked-launch notice so subsequent queued launches still recover', async (t) => {
  const f = await fixture(t);
  const resume = f.holdBeforeWorktree();
  await assert.rejects(f.start(), /interrupted before creating the worktree/);
  const firstChild = f.reserved();
  const [first] = f.service.readRecord().commitments;
  await f.service.saveCommitment(undefined, { ...first, commitmentId: 'c_2' });
  await assert.rejects(
    f.launcher().start({ ...f.input, commitmentId: 'c_2', kind: 'review' }, () => undefined),
    /interrupted before creating the worktree/,
  );
  resume();
  const secondChild = f.service.readRecord().intents[1]?.child;
  assert.ok(secondChild);

  // Sabotage only the first child's branch so its launch fails while the second can succeed.
  await git(f.dir, [
    '-c',
    'user.name=Bot Test',
    '-c',
    'user.email=bot@example.com',
    'commit',
    '--allow-empty',
    '-m',
    'diverged',
  ]);
  await git(f.dir, ['branch', firstChild.workspace.branch, 'HEAD']);

  f.quota.signed_in = true;
  const restored = await f.open();
  const notified: string[] = [];
  await f.launcher(restored).recover((child) => {
    notified.push(child.appSessionId);
    return Promise.reject(new Error('transient inbox write error'));
  });

  assert.deepEqual(notified, [firstChild.appSessionId]);
  assert.equal(
    restored
      .readRecord()
      .intents.find(({ child }) => child?.appSessionId === firstChild.appSessionId)?.state,
    'queued',
  );
  assert.equal(
    restored
      .readRecord()
      .intents.find(({ child }) => child?.appSessionId === secondChild.appSessionId)?.state,
    'delivered',
  );
  assert.deepEqual([...f.accepted.keys()], [secondChild.appSessionId]);
});
