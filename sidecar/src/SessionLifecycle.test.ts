import assert from 'node:assert/strict';
import type {
  CanvasTurnContext,
  ProviderKind,
  ProviderMention,
  ServerEvent,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import { CanvasWorkspace } from './canvas/CanvasWorkspace.js';
import { AUTO_DESIGN_SYSTEM_REF } from './canvas/designSystems.js';
import { canvasRoot, quietBuilds } from './testing/canvasStorageSupport.js';
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { ReasoningEffort } from '@factory/droid-sdk';

import { openChats } from './chatMcpServers.js';
import { mcpSwitches } from './mcpSwitches.js';
import { VISUALS_GUIDANCE } from './sessionGuidance.js';
import { SessionModelSettings } from './SessionModelSettings.js';
import type {
  DelegatedTurnEnd,
  Provider,
  ProviderOpenInput,
  ProviderResumeInput,
  ProviderProcess,
} from './providers/session.js';
import { AgentProcessMonitor } from './processes/AgentProcessMonitor.js';
import { runPrimaryTurn } from './providers/primaryTurn.js';
import { SessionVoice } from './providers/SessionVoice.js';
import { SessionEventFlow } from './SessionEventFlow.js';
import { ClaudeProvider } from './providers/claude/ClaudeProvider.js';
import { CodexProvider } from './providers/codex/CodexProvider.js';
import { DevinProvider } from './providers/devin/DevinProvider.js';
import { devinAcpCli, writeDevinTestCredentials } from './testing/devinAcpCli.js';
import { SessionContext } from './SessionContext.js';
import { providerIdentityCli } from './testing/providerIdentityCli.js';
import { botToolRole, botToolSet } from './bot/botMcpServer.js';
import { DroidProvider } from './providers/droid/DroidProvider.js';
import { DroidProviderSession } from './providers/droid/DroidProviderSession.js';
import {
  assistantTextDelta,
  FakeFactorySession,
  type RecordedCall,
} from './testing/fakeFactoryRuntime.js';
import {
  createCommand,
  createHarness,
  delegatingProvider,
  queueCreate,
  queueLoad,
  requireLive,
  summary,
  turnLease,
  type Harness,
} from './testing/sessionLifecycleHarness.js';
class RejectingInterruptSession extends FakeFactorySession {
  override interrupt(): Promise<void> {
    return super.interrupt().then(() => {
      throw new Error('interrupt rejected');
    });
  }
}

class CallbackCloseSession extends FakeFactorySession {
  constructor(
    sessionId: string,
    calls: RecordedCall[],
    private readonly afterClose: () => Promise<void>,
  ) {
    super(sessionId, {}, calls);
  }

  override async close(): Promise<void> {
    await super.close();
    await this.afterClose();
  }
}

class RejectingCloseSession extends FakeFactorySession {
  override async close(): Promise<void> {
    await super.close();
    throw new Error(`close failed: ${this.sessionId}`);
  }
}

/** A composed prompt's pinned references, as the Canvas pane would supply them. */
function pinned(designId: string): CanvasTurnContext {
  return {
    designs: [{ designId, revisionId: null }],
    elements: [],
    designSystem: { id: 'droidex', version: 1, mode: 'light' },
  };
}

function interruptCount(harness: Harness): number {
  return harness.calls.filter((call) => call.target === 'provider' && call.method === 'interrupt')
    .length;
}

function turnGate() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve: () => resolve() };
}

test('create and cold resume publish only after registration', async () => {
  const created = createHarness();
  const createdProvider = queueCreate(created, 'created-1');
  await created.lifecycle.create(createCommand());
  await createdProvider.waitForPrompts(1);
  const createTrace = created.calls.map((call) => call.method);
  const createPersist = createTrace.indexOf('syncSummaries');
  const createPublished = createTrace.indexOf('session.created');
  assert.ok(createPersist >= 0 && createPersist < createPublished);
  assert.ok(createPublished < createTrace.indexOf('stream'));
  assert.equal(created.registry.getCanonicalSummary('created-1')?.appSessionId, 'created-1');
  assert.equal(created.runtime.createCalls[0]?.cwd, '/workspace');
  assert.equal(created.publicationRegistration.every(Boolean), true);
  const resumed = createHarness([summary('app-2', 'provider-2')]);
  queueLoad(resumed, 'provider-2');
  await resumed.lifecycle.resume('app-2');

  const resumeTrace = resumed.calls.map((call) => call.method);
  assert.deepEqual(
    resumeTrace.filter((method) =>
      ['loadSession', 'autoCompaction.arm', 'onNotification', 'syncSummaries'].includes(method),
    ),
    // The Droid session's own listener, then the compaction subscription.
    ['loadSession', 'onNotification', 'autoCompaction.arm', 'onNotification', 'syncSummaries'],
  );
  assert.deepEqual(
    resumed.events.slice(-2).map((event) => event.type),
    ['session.created', 'session.updated'],
  );
  assert.equal(resumed.runtime.loadCalls[0]?.handlers.cwd, '/workspace');
  assert.equal(resumed.publicationRegistration.every(Boolean), true);
});

test('extra provider roots reach retirement visibility and recovery, and ignore stale notifications', async (t) => {
  const root = { pid: 12345, displayCommand: 'devin-terminal watcher', isAlive: () => true };
  const row = { pid: root.pid, ppid: 1, startedAt: 0, command: 'DROIDEX -e owner' };
  let table = [row];
  const killed: number[] = [];
  const monitor = new AgentProcessMonitor({
    listProcesses: async () => table,
    listWorkingDirectories: async () => new Map(),
    listListeningPorts: async () => new Map(),
    kill: (pid) => {
      killed.push(pid);
      table = table.filter((item) => item.pid !== pid);
    },
    emit: () => undefined,
    schedule: () => ({ cancel() {} }),
    scheduleKillPoll: (callback) => {
      setImmediate(callback);
      return { cancel() {} };
    },
    now: () => 100_000,
  });
  t.after(() => monitor.dispose());
  const h = createHarness([], undefined, { agentProcesses: monitor });
  queueCreate(h, 'app-processes');
  const provider = new DroidProvider(h.runtime, () => undefined);
  const create = provider.create.bind(provider);
  let notify: (roots: readonly ProviderProcess[]) => void = () => undefined;
  let unsubscribed = false;
  provider.create = async (input) =>
    Object.assign(await create(input), {
      onProcessRootsChanged: (listener: typeof notify) => {
        notify = listener;
        listener([root]);
        return () => {
          unsubscribed = true;
        };
      },
    });
  h.setProvider(provider);
  await h.lifecycle.create(createCommand());
  await monitor.scan();
  assert.deepEqual(
    monitor.processesFor('app-processes').map((entry) => entry.command),
    ['devin-terminal watcher'],
  );
  const recorded = monitor.snapshotPids();
  assert.deepEqual(recorded, [{ appSessionId: 'app-processes', pid: root.pid, startedAt: 0 }]);
  notify([]);
  assert.equal(monitor.hasProcesses('app-processes'), false);
  assert.deepEqual(monitor.snapshotPids(), []);
  notify([root]);
  await monitor.scan();
  await monitor.killRecorded(recorded);
  assert.deepEqual(killed, [root.pid]);
  await h.lifecycle.close('app-processes');
  assert.equal(unsubscribed, true);
  table = [row];
  notify([root]);
  await monitor.scan();
  assert.equal(monitor.hasProcesses('app-processes'), false);
  assert.deepEqual(monitor.snapshotPids(), []);
});

test('folder-less chats run and resume in the DROIDEX chats directory', async (t) => {
  const userDataDir = await mkdtemp(join(tmpdir(), 'droidex-user-data-'));
  const previousUserDataDir = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = userDataDir;
  t.after(async () => {
    if (previousUserDataDir === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previousUserDataDir;
    await rm(userDataDir, { recursive: true, force: true });
  });

  const harness = createHarness();
  const provider = queueCreate(harness, 'plain-chat');
  await harness.lifecycle.create({ ...createCommand(), cwd: '' });
  await provider.waitForPrompts(1);

  const chatCwd = join(userDataDir, 'chats');
  assert.equal(harness.runtime.createCalls[0]?.cwd, chatCwd);
  assert.equal((await stat(chatCwd)).isDirectory(), true);
  assert.deepEqual(
    harness.registry.getCanonicalSummary('plain-chat') && {
      cwd: harness.registry.getCanonicalSummary('plain-chat')?.cwd,
      workspaceKind: harness.registry.getCanonicalSummary('plain-chat')?.workspaceKind,
    },
    { cwd: '', workspaceKind: 'none' },
  );

  const resumed = createHarness([
    summary('old-chat', 'provider-old', { cwd: '', workspaceKind: 'none' }),
  ]);
  queueLoad(resumed, 'provider-old');
  await resumed.lifecycle.resume('old-chat');
  assert.equal(resumed.runtime.loadCalls[0]?.handlers.cwd, chatCwd);
});

test('a session in a folder whose design-system.json names a kit opens told to build from it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kit-app-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const broken = join(root, 'broken');
  await mkdir(app);
  await mkdir(broken);
  const manifest = { id: 'acme', version: 2, name: 'Acme', mode: 'light' } as const;
  await writeFile(join(app, 'design-system.json'), JSON.stringify(manifest));
  await writeFile(join(broken, 'design-system.json'), JSON.stringify({ id: 'acme' }));

  const created = createHarness();
  for (const [id, cwd, sessionPurpose] of [
    ['kit-chat', app, 'chat'],
    ['kit-design', app, 'design'],
    ['broken-chat', broken, 'chat'],
  ] as const) {
    queueCreate(created, id);
    await created.lifecycle.create({ ...createCommand(), cwd, sessionPurpose });
  }
  const [chat, design, invalid] = created.runtime.createCalls;
  assert.match(chat?.systemPrompt ?? '', /version 2 of the DROIDEX design system acme/);
  assert.match(chat?.systemPrompt ?? '', /read AGENTS\.md and DESIGN\.md/);
  assert.equal(design?.systemPrompt, undefined);
  assert.equal(invalid?.systemPrompt, VISUALS_GUIDANCE);

  const resumed = createHarness([summary('kit-chat', 'provider-kit', { cwd: app })]);
  let resumedWith: ProviderResumeInput['appDesignSystem'];
  resumed.setProvider(
    harnessResumeProvider(
      resumed,
      new FakeFactorySession('provider-kit', {}, resumed.calls),
      'claude',
      (_, input) => {
        resumedWith = input.appDesignSystem;
      },
    ),
  );
  await resumed.lifecycle.resume('kit-chat');
  assert.deepEqual(resumedWith, { id: 'acme', version: 2, mode: 'light' });
});

test('create omits an unarmed daemon compaction limit from its summary', async () => {
  const harness = createHarness();
  const provider = queueCreate(harness, 'unarmed-create');
  harness.setEnableAutoCompaction(() => Promise.resolve(false));

  await harness.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);

  const created = harness.events.find(
    (event) => event.type === 'session.created' && event.session.appSessionId === 'unarmed-create',
  );
  assert.equal(created?.type, 'session.created');
  assert.equal(created.session.compactionTokenLimit, undefined);
  assert.equal(
    harness.registry.getCanonicalSummary('unarmed-create')?.compactionTokenLimit,
    undefined,
  );
  assert.equal(
    harness.calls.some(
      (call) =>
        call.method === 'autoCompaction.arm' &&
        call.args[0] === 'unarmed-create' &&
        call.args[1] === 800,
    ),
    true,
  );
});

function openedResourceCloses(harness: Harness): unknown[][] {
  return harness.calls
    .filter((call) => call.method === 'mcp.close' || call.method === 'session.close')
    .map((call) => [call.method, call.args[0]]);
}

test('a create or resume that fails at any stage closes what it opened and publishes nothing', async () => {
  const unopened = createHarness();
  unopened.runtime.createQueue.push(new Error('create failed'));
  await unopened.lifecycle.create(createCommand());
  assert.deepEqual(openedResourceCloses(unopened), [['mcp.close', 'mcp-1']]);
  assert.equal(unopened.history.persisted.length, 0);
  assert.equal(
    unopened.events.some((event) => event.type === 'session.created'),
    false,
  );
  assert.equal(
    unopened.events.some(
      (event) =>
        event.type === 'error' &&
        event.code === 'session.create_failed' &&
        event.clientRef === 'client-1' &&
        event.message === 'create failed',
    ),
    true,
  );

  const created = createHarness();
  queueCreate(created, 'failed-create');
  created.setEnableAutoCompaction(() => Promise.reject(new Error('create setup failed')));
  await created.lifecycle.create(createCommand());
  assert.deepEqual(openedResourceCloses(created), [
    ['mcp.close', 'mcp-1'],
    ['session.close', 'failed-create'],
  ]);
  assert.equal(created.registry.getLive('failed-create'), undefined);

  const resumed = createHarness([summary('failed-resume-app', 'failed-resume-provider')]);
  queueLoad(resumed, 'failed-resume-provider');
  resumed.setEnableAutoCompaction(() => Promise.reject(new Error('resume setup failed')));
  await resumed.lifecycle.resume('failed-resume-app');
  assert.deepEqual(openedResourceCloses(resumed), [
    ['mcp.close', 'mcp-1'],
    ['session.close', 'failed-resume-provider'],
  ]);
  assert.equal(resumed.registry.getLive('failed-resume-app'), undefined);

  // A registration that cannot persist leaves nothing indexed.
  const unregistered = createHarness();
  queueCreate(unregistered, 'failed-registration');
  unregistered.runtime.processIds.set('failed-registration', 4321);
  unregistered.history.nextSyncError = new Error('persist failed');
  await unregistered.lifecycle.create(createCommand());
  assert.deepEqual(openedResourceCloses(unregistered), [
    ['mcp.close', 'mcp-1'],
    ['session.close', 'failed-registration'],
  ]);
  assert.equal(unregistered.registry.getLive('failed-registration'), undefined);
  assert.equal(
    unregistered.events.some(
      (event) => event.type === 'error' && event.message === 'persist failed',
    ),
    true,
  );
  // Kill-then-untrack, same order as the normal close path: anything the
  // provider spawned before the failure is only reachable while it is alive.
  assert.deepEqual(
    unregistered.calls
      .filter((call) => call.method.startsWith('processes.') && call.method !== 'processes.track')
      .map((call) => call.method),
    ['processes.killSession', 'processes.untrack'],
  );
});

test('post-registration failures retain cleanup ownership through a process outage', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const created = createHarness();
  queueCreate(created, 'failed-create-publication');
  let discoveryFailed = true;
  created.setProcessKiller(async () => {
    if (discoveryFailed) throw new Error('process discovery unavailable');
  });
  created.setChildCloser(async () => {
    created.calls.push({ target: 'cleanup', method: 'children.close', args: [] });
  });
  created.failNextEmit('session.created', new Error('create publication failed'));

  await created.lifecycle.create(createCommand());
  const failedOpen = requireLive(created, 'failed-create-publication');
  assert.equal(failedOpen.turn.closeMode, 'discard-pending');
  assert.equal(
    created.calls.some((call) => call.method === 'session.close'),
    false,
  );
  assert.equal(
    created.calls.some((call) => call.method === 'mcp.close'),
    false,
  );
  discoveryFailed = false;
  t.mock.timers.tick(5000);
  await failedOpen.closePromise;

  assert.deepEqual(
    created.calls
      .map((call) => call.method)
      .filter((method) =>
        ['processes.killSession', 'children.close', 'session.close'].includes(method),
      ),
    ['processes.killSession', 'processes.killSession', 'children.close', 'session.close'],
  );
  assert.equal(created.registry.getLive('failed-create-publication'), undefined);
  assert.deepEqual(
    created.calls
      .filter((call) => ['unsubscribe', 'mcp.close', 'session.close'].includes(call.method))
      .map((call) => [call.method, call.args[0]]),
    [
      ['unsubscribe', 'failed-create-publication'],
      ['mcp.close', 'mcp-1'],
      // The Droid session's own listener goes as the session closes.
      ['unsubscribe', 'failed-create-publication'],
      ['session.close', 'failed-create-publication'],
    ],
  );
  assert.equal(
    created.events.some(
      (event) => event.type === 'error' && event.message === 'create publication failed',
    ),
    true,
  );

  const resumed = createHarness([
    summary('failed-resume-publication-app', 'failed-resume-publication-provider'),
  ]);
  queueLoad(resumed, 'failed-resume-publication-provider');
  resumed.failNextEmit('session.created', new Error('resume publication failed'));

  await resumed.lifecycle.resume('failed-resume-publication-app');

  assert.equal(resumed.registry.getLive('failed-resume-publication-app'), undefined);
  assert.deepEqual(
    resumed.calls
      .filter((call) => ['unsubscribe', 'mcp.close', 'session.close'].includes(call.method))
      .map((call) => [call.method, call.args[0]]),
    [
      ['unsubscribe', 'failed-resume-publication-provider'],
      ['mcp.close', 'mcp-1'],
      ['unsubscribe', 'failed-resume-publication-provider'],
      ['session.close', 'failed-resume-publication-provider'],
    ],
  );
  assert.equal(
    resumed.events.some(
      (event) => event.type === 'error' && event.message === 'resume publication failed',
    ),
    true,
  );
});

test('an eager resume and immediate send share one provider load', async () => {
  const harness = createHarness([summary('warm-app', 'warm-provider')]);
  const provider = queueLoad(harness, 'warm-provider');
  let releaseLimit: (limit: number) => void = () => undefined;
  const loaded = new Promise<void>((atLimit) => {
    harness.setCompactionLimit(
      () =>
        new Promise<number>((resolve) => {
          releaseLimit = resolve;
          atLimit();
        }),
    );
  });

  const warming = harness.lifecycle.resume('warm-app');
  await loaded;
  const sending = harness.lifecycle.send('warm-app', 'send while warming');

  assert.equal(harness.runtime.loadCalls.length, 1);
  releaseLimit(800);
  assert.equal(await warming, harness.registry.getLive('warm-app'));
  await sending;
  assert.deepEqual(provider.prompts, ['send while warming']);
  assert.equal(harness.runtime.loadCalls.length, 1);
});

test('pending resumes prevent cleanup without holding unrelated opens', async () => {
  const h = createHarness([{ ...summary('pending', 'provider'), cwd: '/repo/wt' }]);
  queueLoad(h, 'provider');
  let releaseLimit: (limit: number) => void = () => undefined;
  const loaded = new Promise<void>((atLimit) => {
    h.setCompactionLimit(
      () =>
        new Promise<number>((resolve) => {
          releaseLimit = resolve;
          atLimit();
        }),
    );
  });
  const resume = h.lifecycle.resume('pending');
  await loaded;
  assert.equal(
    h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {}),
    undefined,
  );
  const unrelated = h.lifecycle.reserveWorktreeRemoval('/other', () => {});
  assert.ok(unrelated);
  unrelated.release();
  releaseLimit(800);
  await resume;
});

test('orphaned removal targets refuse opens and terminals but never removal retries', async () => {
  const h = createHarness();
  h.lifecycle.blockOrphanedRemovalTarget('/repo/wt');
  queueCreate(h, 'blocked-create');
  assert.equal(await h.lifecycle.create({ ...createCommand(), cwd: '/repo/wt/nested' }), undefined);
  assert.equal(h.runtime.createCalls.length, 0);
  assert.equal(h.lifecycle.acquireTerminalAdmission('/repo/wt'), undefined);
  // The retrying removal itself must still be able to reserve the checkout.
  const retry = h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {});
  assert.ok(retry);
  retry.commit();
  retry.release();
  queueCreate(h, 'unrelated-create');
  await h.lifecycle.create({ ...createCommand(), cwd: '/other' });
  assert.equal(h.runtime.createCalls.length, 1, 'unrelated checkouts stay open');
  h.lifecycle.clearOrphanedRemovalTarget('/repo/wt');
  assert.ok(h.lifecycle.acquireTerminalAdmission('/repo/wt'));
  queueCreate(h, 'cleared-create');
  await h.lifecycle.create({ ...createCommand(), cwd: '/repo/wt' });
  assert.equal(h.runtime.createCalls.length, 2);
});

test('worktree cleanup skips pending opens and yields checking ownership to new opens', async () => {
  const h = createHarness();
  queueCreate(h, 'first-create');
  let releaseLimit: (limit: number) => void = () => undefined;
  h.setCompactionLimit(
    () =>
      new Promise<number>((resolve) => {
        releaseLimit = resolve;
      }),
  );
  const first = h.lifecycle.create({ ...createCommand(), cwd: '/repo/wt' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(
    h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {}),
    undefined,
  );
  let cancelled = false;
  const other = h.lifecycle.reserveWorktreeRemoval('/other', () => {
    cancelled = true;
  });
  assert.ok(other, 'unrelated pending opens do not prevent cleanup');
  other.release();
  releaseLimit(800);
  await first;
  h.setCompactionLimit(() => Promise.resolve(800));
  const reservation = h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {
    cancelled = true;
    reservation?.release();
  });
  assert.ok(reservation);
  queueCreate(h, 'second-create');
  await h.lifecycle.create({ ...createCommand(), cwd: '/repo/wt/nested' });
  assert.equal(cancelled, true);
  assert.equal(h.runtime.createCalls.length, 2);
});

test('only opens in the deleting checkout are rejected until Git settles', async () => {
  const h = createHarness([{ ...summary('resume', 'resume-provider'), cwd: '/repo/wt' }]);
  const reservation = h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {});
  assert.ok(reservation);
  reservation.commit();
  queueLoad(h, 'resume-provider');
  assert.equal(await h.lifecycle.resume('resume'), undefined);
  queueCreate(h, 'unrelated');
  await h.lifecycle.create({ ...createCommand(), cwd: '/other' });
  assert.equal(h.runtime.loadCalls.length, 0);
  reservation.release();
  await h.lifecycle.resume('resume');
  assert.equal(h.runtime.loadCalls.length, 1);
});

test('committed removal rejects create and resume through filesystem aliases', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'worktree-admission-'));
  const checkout = join(directory, 'Checkout');
  const alias = join(directory, 'alias');
  await mkdir(checkout);
  await symlink(checkout, alias);
  const h = createHarness([{ ...summary('aliased', 'provider'), cwd: alias }]);
  const reservation = h.lifecycle.reserveWorktreeRemoval(checkout, () => {});
  assert.ok(reservation);
  reservation.commit();
  try {
    queueCreate(h, 'unexpected');
    queueLoad(h, 'provider');
    await h.lifecycle.create({ ...createCommand(), cwd: join(alias, 'missing-child') });
    assert.equal(await h.lifecycle.resume('aliased'), undefined);
    assert.equal(h.runtime.createCalls.length, 0);
    assert.equal(h.runtime.loadCalls.length, 0);
    // Exercise case aliases only on filesystems that actually support them.
    if (await stat(join(directory, 'checkout')).catch(() => null)) {
      await h.lifecycle.create({ ...createCommand(), cwd: join(directory, 'checkout') });
      assert.equal(h.runtime.createCalls.length, 0);
    }
    await rm(checkout, { recursive: true });
    await h.lifecycle.create({ ...createCommand(), cwd: alias });
    assert.equal(
      h.runtime.createCalls.length,
      0,
      'a dangling alias still belongs to committed removal',
    );
  } finally {
    reservation.release();
    await rm(directory, { recursive: true, force: true });
  }
});

test('foreign-owned temporary worktrees refuse create and resume', async () => {
  const base = await mkdtemp(join(tmpdir(), 'worktree-foreign-'));
  const checkout = join(base, '.worktrees', 'task-name', basename(base));
  const gitdir = join(base, '.git', 'worktrees', 'task-name');
  await mkdir(checkout, { recursive: true });
  await mkdir(gitdir, { recursive: true });
  await writeFile(join(checkout, '.git'), `gitdir: ${gitdir}\n`);
  await writeFile(join(gitdir, 'droidex-temporary'), '11111111-2222-3333-4444-555555555555\n');
  const h = createHarness([{ ...summary('foreign-session', 'foreign-provider'), cwd: checkout }]);
  try {
    queueCreate(h, 'unexpected');
    queueLoad(h, 'foreign-provider');
    await h.lifecycle.create({ ...createCommand(), cwd: join(checkout, 'src') });
    assert.equal(h.runtime.createCalls.length, 0);
    assert.equal(await h.lifecycle.resume('foreign-session'), undefined);
    assert.equal(h.runtime.loadCalls.length, 0);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('failed lazy resume emits only the original load error', async () => {
  const harness = createHarness([summary('lazy-failure-app', 'lazy-failure-provider')]);
  harness.runtime.loadQueue.set('lazy-failure-provider', [new Error('provider load failed')]);

  await harness.lifecycle.send('lazy-failure-app', 'not delivered');

  assert.deepEqual(
    harness.events
      .filter((event): event is Extract<ServerEvent, { type: 'error' }> => event.type === 'error')
      .map((event) => event.message),
    ['provider load failed'],
  );
});

test('failed turn setup clears streaming so the next send can run', async () => {
  const harness = createHarness();
  const provider = queueCreate(harness, 'setup-recovery');
  await harness.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  harness.history.nextSyncError = new Error('persist failed');

  await assert.rejects(harness.lifecycle.send('setup-recovery', 'failed setup'), /persist failed/);

  assert.equal(requireLive(harness, 'setup-recovery').turn.streaming, false);
  await harness.lifecycle.send('setup-recovery', 'recovered');
  assert.deepEqual(provider.prompts, ['first', 'recovered']);
});

test('queued sends stay FIFO, and send-now moves a pending steer to the front', async () => {
  const fifo = createHarness();
  const fifoProvider = queueCreate(fifo, 'fifo');
  const fifoGate = fifoProvider.deferNextStream();
  await fifo.lifecycle.create(createCommand('first'));
  await fifoProvider.waitForPrompts(1);
  await fifo.lifecycle.send('fifo', 'second');
  await fifo.lifecycle.send('fifo', 'third');
  fifoGate.resolve();
  await fifoProvider.waitForPrompts(3);
  assert.deepEqual(fifoProvider.prompts, ['first', 'second', 'third']);
  const steered = createHarness();
  const steerProvider = queueCreate(steered, 'steered');
  const steerGate = steerProvider.deferNextStream();
  await steered.lifecycle.create(createCommand('first'));
  await steerProvider.waitForPrompts(1);
  await steered.lifecycle.send('steered', 'queued');
  // Droid takes no steer yet, so both wait on the queue, still pending.
  await steered.lifecycle.send('steered', 'steer one', undefined, 'steer-1');
  await steered.lifecycle.send('steered', 'steer two', undefined, 'steer-2');
  assert.deepEqual(steered.registry.getCanonicalSummary('steered')?.pendingSteers, [
    { id: 'steer-1', text: 'steer one', canWithdraw: true },
    { id: 'steer-2', text: 'steer two', canWithdraw: true },
  ]);
  await steered.lifecycle.sendNow('steered', 'steer-2');
  await steered.lifecycle.sendNow('steered', 'steer-1');
  steerGate.resolve();
  await steerProvider.waitForPrompts(4);
  assert.deepEqual(steerProvider.prompts, ['first', 'steer one', 'queued', 'steer two']);
  // The second send-now lands while the first interrupt is still in flight and
  // reorders the queue instead of interrupting the turn that sends it; the
  // rest keeps the order it was sent in.
  assert.equal(interruptCount(steered), 1);
});

test('withdrawal requires harness confirmation, including during Send now, and never resends', async () => {
  for (const provider of ['droid', 'codex', 'claude'] as const) {
    const h = createHarness();
    const backend = queueCreate(h, provider);
    const turn = backend.deferNextStream();
    await h.lifecycle.create(createCommand('first'));
    await backend.waitForPrompts(1);
    const live = requireLive(h, provider);
    let settleDelivery: (outcome: boolean | 'withdrawn') => void = () => undefined;
    const handedOver = turnGate();
    live.session = {
      provider,
      providerSessionId: provider,
      autonomy: live.session.autonomy,
      stream: live.session.stream.bind(live.session),
      setModel: live.session.setModel.bind(live.session),
      setAutonomy: live.session.setAutonomy.bind(live.session),
      interrupt: live.session.interrupt.bind(live.session),
      close: live.session.close.bind(live.session),
      steer: (_text, _mentions, steerId) => {
        assert.equal(steerId, 'held');
        return new Promise((resolve) => {
          settleDelivery = resolve;
          handedOver.resolve();
        });
      },
    };
    let confirmed = false;
    if (provider === 'claude')
      live.session.withdrawSteer = (steerId) => {
        assert.equal(steerId, 'held');
        if (confirmed) settleDelivery('withdrawn');
        return Promise.resolve(confirmed);
      };
    const pending = () => h.registry.getCanonicalSummary(provider)?.pendingSteers;

    live.compacting = true;
    await h.lifecycle.send(provider, 'queued', undefined, 'queued');
    assert.deepEqual(pending(), [{ id: 'queued', text: 'queued', canWithdraw: true }]);
    live.turn.beginClose('preserve-pending');
    assert.equal((await h.lifecycle.withdrawSteer(provider, 'queued'))?.text, 'queued');
    assert.deepEqual(pending(), []);
    live.turn.reopenAfterFailedClose();
    live.compacting = false;
    assert.equal(await h.lifecycle.withdrawSteer(provider, 'unknown'), undefined);

    const sending = h.lifecycle.send(provider, 'held', undefined, 'held');
    await handedOver.promise;
    assert.deepEqual(pending(), [{ id: 'held', text: 'held', canWithdraw: provider === 'claude' }]);
    assert.equal(await h.lifecycle.withdrawSteer(provider, 'held'), undefined);
    assert.equal(pending()?.length, 1);
    if (provider === 'claude') {
      confirmed = true;
      assert.equal((await h.lifecycle.withdrawSteer(provider, 'held'))?.text, 'held');
      await sending;
    } else {
      const interrupt = backend.deferNextInterrupt();
      const stopping = h.lifecycle.sendNow(provider, 'held');
      assert.deepEqual(pending(), [{ id: 'held', text: 'held', canWithdraw: false }]);
      assert.equal(await h.lifecycle.withdrawSteer(provider, 'held'), undefined);
      settleDelivery(false);
      await sending;
      interrupt.resolve();
      await stopping;
      assert.deepEqual(pending(), [{ id: 'held', text: 'held', canWithdraw: true }]);
      assert.equal((await h.lifecycle.withdrawSteer(provider, 'held'))?.text, 'held');
    }
    assert.deepEqual(pending(), []);
    turn.resolve();
    await live.turn.turnPromise;
    assert.deepEqual(backend.prompts, ['first']);
    assert.equal(
      h.calls.some((call) => call.method === 'appendSteer'),
      false,
    );
  }
});

test('a confirmed withdrawal returns the prompt and records its receipt while closing', async () => {
  const closeGate = turnGate();
  const h = createHarness([], undefined, { stopVoiceSession: () => closeGate.promise });
  const backend = queueCreate(h, 'closing-withdrawal');
  const turn = backend.deferNextStream();
  await h.lifecycle.create(createCommand());
  await backend.waitForPrompts(1);
  const live = requireLive(h, 'closing-withdrawal');
  const text = 'Give this full prompt back\nwith its second line';
  const mentions: ProviderMention[] = [{ kind: 'skill', name: 'review', path: '/skills/review' }];
  const handedOver = turnGate();
  let settleDelivery: (outcome: boolean | 'withdrawn') => void = () => undefined;
  live.session.steer = () =>
    new Promise((resolve) => {
      settleDelivery = resolve;
      handedOver.resolve();
    });
  let confirmCancellation: (confirmed: boolean) => void = () => undefined;
  live.session.withdrawSteer = () =>
    new Promise((resolve) => {
      confirmCancellation = resolve;
    });
  const sending = h.lifecycle.send('closing-withdrawal', text, mentions, 'held');
  await handedOver.promise;
  const withdrawing = h.lifecycle.withdrawSteer('closing-withdrawal', 'held');
  const closing = h.lifecycle.close('closing-withdrawal');
  try {
    confirmCancellation(true);
    const prompt = await withdrawing;
    assert.equal(prompt?.text, text);
    assert.deepEqual(prompt?.mentions, mentions);
    assert.deepEqual(await h.lifecycle.withdrawSteer('closing-withdrawal', 'held'), {
      text,
      mentions,
    });
  } finally {
    settleDelivery('withdrawn');
    await sending;
    turn.resolve();
    await live.turn.turnPromise;
    closeGate.resolve();
    await closing;
  }
  assert.deepEqual(backend.prompts, ['first']);
  assert.equal(
    h.calls.some((call) => call.method === 'appendSteer'),
    false,
  );
});

test('withdrawal retries replay full queued and harness receipts, never a delivered prompt', async () => {
  const h = createHarness();
  const backend = queueCreate(h, 'receipts');
  const turn = backend.deferNextStream();
  await h.lifecycle.create(createCommand());
  await backend.waitForPrompts(1);
  const live = requireLive(h, 'receipts');
  const text = 'Full prompt\n'.repeat(300);
  const mentions: ProviderMention[] = [{ kind: 'skill', name: 'review', path: '/skills/review' }];
  const expected = { text, mentions };

  live.compacting = true;
  await h.lifecycle.send('receipts', text, mentions, 'queued');
  assert.ok(await h.lifecycle.withdrawSteer('receipts', 'queued'));
  assert.deepEqual(await h.lifecycle.withdrawSteer('receipts', 'queued'), expected);
  live.compacting = false;

  const handedOver = turnGate();
  let confirm: () => void = () => undefined;
  live.session.steer = () =>
    new Promise((resolve) => {
      confirm = () => resolve('withdrawn');
      handedOver.resolve();
    });
  live.session.withdrawSteer = async () => {
    confirm();
    return true;
  };
  const sending = h.lifecycle.send('receipts', text, mentions, 'held');
  await handedOver.promise;
  assert.ok(await h.lifecycle.withdrawSteer('receipts', 'held'));
  await sending;
  assert.deepEqual(await h.lifecycle.withdrawSteer('receipts', 'held'), expected);

  live.session.steer = async () => true;
  await h.lifecycle.send('receipts', 'delivered', undefined, 'delivered');
  assert.equal(await h.lifecycle.withdrawSteer('receipts', 'delivered'), undefined);
  assert.deepEqual(h.registry.getCanonicalSummary('receipts')?.pendingSteers, []);
  turn.resolve();
  await live.turn.turnPromise;
  assert.deepEqual(backend.prompts, ['first']);
});

test('a prompt from another chat steers the running turn without waiting for it', async () => {
  const harness = createHarness();
  const provider = queueCreate(harness, 'target');
  const gate = provider.deferNextStream();
  await harness.lifecycle.create(createCommand('first'));
  await provider.waitForPrompts(1);
  const always = () => true;
  assert.equal(await harness.lifecycle.steerRunningTurn('unknown', 'nowhere to go', always), false);
  // A prompt the chat could not take is reported, not dropped behind a success.
  harness.setPendingApply(() => Promise.resolve(false));
  assert.equal(
    await harness.lifecycle.steerRunningTurn('target', 'settings failed', always),
    false,
  );
  // A guard that turns false while the chat takes it withdraws it.
  let allowed = true;
  harness.setPendingApply(() => {
    allowed = false;
    return Promise.resolve(true);
  });
  assert.equal(
    await harness.lifecycle.steerRunningTurn('target', 'withdrawn', () => allowed),
    false,
  );
  harness.setPendingApply(() => Promise.resolve(true));

  allowed = true;
  assert.equal(
    await harness.lifecycle.steerRunningTurn('target', 'withdrawn behind the turn', () => allowed),
    true,
  );
  assert.equal(
    await harness.lifecycle.steerRunningTurn('target', 'from another chat', always),
    true,
  );
  // It is pending the way the user's own steer is; Droid takes no steer yet,
  // so it waits behind the turn.
  const pending = () =>
    harness.registry.getCanonicalSummary('target')?.pendingSteers?.map((steer) => steer.text);
  for (let tick = 0; tick < 100 && pending()?.length !== 2; tick += 1)
    await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(pending(), ['withdrawn behind the turn', 'from another chat']);
  assert.equal(interruptCount(harness), 0);

  // A guard that turns false while it waits behind the turn drops it there,
  // and the message behind it still runs.
  allowed = false;
  gate.resolve();
  await provider.waitForPrompts(2);
  assert.deepEqual(provider.prompts, ['first', 'from another chat']);
});

test('send-now queues without interrupting compaction and reports interrupt rejection', async () => {
  const compacting = createHarness();
  const provider = queueCreate(compacting, 'compacting');
  await compacting.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const live = requireLive(compacting, 'compacting');
  live.compacting = true;
  await compacting.lifecycle.send('compacting', 'manual', undefined, 'manual');
  await compacting.lifecycle.sendNow('compacting', 'manual');
  live.compacting = false;
  live.autoCompacting = true;
  await compacting.lifecycle.send('compacting', 'automatic', undefined, 'automatic');
  await compacting.lifecycle.sendNow('compacting', 'automatic');
  assert.deepEqual(
    live.turn.pendingSends.map((prompt) => prompt.text),
    ['automatic', 'manual'],
  );
  assert.equal(interruptCount(compacting), 0);
  const rejected = createHarness();
  const rejectingProvider = new RejectingInterruptSession('rejected', {}, rejected.calls);
  const gate = rejectingProvider.deferNextStream();
  rejected.runtime.createQueue.push(rejectingProvider);
  await rejected.lifecycle.create(createCommand());
  await rejectingProvider.waitForPrompts(1);
  await rejected.lifecycle.send('rejected', 'keep queued', undefined, 'steer');
  await rejected.lifecycle.sendNow('rejected', 'steer');
  assert.deepEqual(
    requireLive(rejected, 'rejected').turn.pendingSends.map((prompt) => prompt.text),
    ['keep queued'],
  );
  assert.equal(requireLive(rejected, 'rejected').turn.interruptingToSend, false);
  assert.equal(
    rejected.events.some(
      (event) => event.type === 'error' && event.code === 'session.send_now_failed',
    ),
    true,
  );
  gate.resolve();
  await rejectingProvider.waitForPrompts(2);
});

test('a turn that ends while send-now is stopping it waits for the interrupt before the next prompt', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'racing');
  const turn = provider.deferNextStream();
  await h.lifecycle.create(createCommand('first'));
  await provider.waitForPrompts(1);
  await h.lifecycle.send('racing', 'urgent', undefined, 'urgent');
  const interrupt = provider.deferNextInterrupt();
  const sending = h.lifecycle.sendNow('racing', 'urgent');
  // The turn finishes on its own before the harness acknowledges the
  // interrupt, which would otherwise land on the turn started next.
  turn.resolve();
  for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(provider.prompts, ['first']);
  interrupt.resolve();
  await sending;
  await provider.waitForPrompts(2);
  assert.deepEqual(provider.prompts, ['first', 'urgent']);
});

test('a Stop acknowledged after a newer turn started leaves that turn running', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'late-stop');
  const first = provider.deferNextStream();
  await h.lifecycle.create(createCommand('first'));
  await provider.waitForPrompts(1);
  const interrupt = provider.deferNextInterrupt();
  const stopping = h.lifecycle.interrupt('late-stop');
  first.resolve();
  const live = requireLive(h, 'late-stop');
  while (live.turn.streaming) await new Promise((resolve) => setImmediate(resolve));
  const second = provider.deferNextStream();
  const sending = h.lifecycle.send('late-stop', 'second');
  await provider.waitForPrompts(2);
  interrupt.resolve();
  await stopping;
  assert.equal(live.turn.streaming, true);
  assert.equal(h.registry.getCanonicalSummary('late-stop')?.streaming, true);
  second.resolve();
  await sending;
});

test('a steer is pending until the harness delivers it, and one refused late still runs', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'steer');
  const gate = provider.deferNextStream();
  await h.lifecycle.create(createCommand('first'));
  await provider.waitForPrompts(1);
  const live = requireLive(h, 'steer');
  const deliveries: ((delivered: boolean) => void)[] = [];
  live.session.steer = () =>
    new Promise<boolean>((settle) => {
      deliveries.push(settle);
    });
  const harnessHas = async (count: number) => {
    while (deliveries.length < count) await new Promise((resolve) => setImmediate(resolve));
  };
  const pendingSteers = () => h.registry.getCanonicalSummary('steer')?.pendingSteers;

  const delivered = h.lifecycle.send('steer', 'delivered', undefined, 'steer-1');
  await harnessHas(1);
  assert.deepEqual(pendingSteers(), [{ id: 'steer-1', text: 'delivered', canWithdraw: true }]);
  deliveries[0](true);
  await delivered;
  assert.deepEqual(pendingSteers(), []);
  assert.deepEqual(
    h.calls.filter((call) => call.method === 'appendSteer').map((call) => call.args),
    [['steer', 'delivered', 'steer-1']],
  );

  // A refusal that lands after the turn settled still runs as the next turn.
  const late = h.lifecycle.send('steer', 'late', undefined, 'steer-2');
  await harnessHas(2);
  const nextGate = provider.deferNextStream();
  gate.resolve();
  while (live.turn.streaming) await new Promise((resolve) => setImmediate(resolve));
  deliveries[1](false);
  await provider.waitForPrompts(2);
  assert.deepEqual(provider.prompts, ['first', 'late']);
  assert.equal(interruptCount(h), 0);

  // Send now takes a steer back and stops the turn, but the harness delivers
  // it first: it is not sent again.
  const raced = h.lifecycle.send('steer', 'raced', undefined, 'steer-3');
  await harnessHas(3);
  await h.lifecycle.sendNow('steer', 'steer-3');
  deliveries[2](true);
  await raced;
  assert.deepEqual(live.turn.pendingSends, []);
  assert.equal(interruptCount(h), 1);
  nextGate.resolve();
  await late;
});

test('a provider swap during compaction preserves a pending steer outcome', async () => {
  for (const outcome of [false, true, 'withdrawn'] as const) {
    const h = createHarness();
    const provider = queueCreate(h, 'steer');
    const turn = provider.deferNextStream();
    await h.lifecycle.create(createCommand('first'));
    await provider.waitForPrompts(1);
    const live = requireLive(h, 'steer');
    const handedOver = turnGate();
    let settleDelivery: (outcome: boolean | 'withdrawn') => void = () => undefined;
    live.session.steer = () =>
      new Promise((resolve) => {
        settleDelivery = resolve;
        handedOver.resolve();
      });

    const sending = h.lifecycle.send('steer', 'held', undefined, 'held');
    await handedOver.promise;
    live.compacting = true;
    const replacement = new FakeFactorySession('replacement', {}, h.calls);
    live.session = new DroidProviderSession('steer', replacement, h.runtime, 'low');
    settleDelivery(outcome);
    await sending;

    assert.deepEqual(
      h.registry.getCanonicalSummary('steer')?.pendingSteers,
      outcome === false ? [{ id: 'held', text: 'held', canWithdraw: true }] : [],
    );
    assert.deepEqual(
      h.calls.filter((call) => call.method === 'appendSteer').map((call) => call.args),
      outcome === true ? [['steer', 'held', 'held']] : [],
    );
    live.compacting = false;
    turn.resolve();
    await live.turn.turnPromise;
    if (outcome === false) await replacement.waitForPrompts(1);
    assert.deepEqual(replacement.prompts, outcome === false ? ['held'] : []);
  }
});

test('a turn persists recent activity at start and completion while queued sends leave it alone', async () => {
  // Recency survives a restart mid-turn; streaming suppresses unread until
  // the response completes.
  const harness = createHarness();
  const provider = queueCreate(harness, 'touch');
  await harness.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  harness.registry.updateSummary(
    'touch',
    { phase: 'paused', interruptReason: 'The previous turn did not continue.' },
    { touchActivity: false },
  );
  const before = harness.registry.getCanonicalSummary('touch')?.updatedAt;
  assert.ok(before !== undefined);

  const gate = provider.deferNextStream();
  const sending = harness.lifecycle.send('touch', 'second');
  await provider.waitForPrompts(2);
  const mid = harness.registry.getCanonicalSummary('touch');
  assert.equal(mid?.streaming, true);
  assert.equal(mid?.interruptReason, undefined);
  assert.ok(mid !== undefined && mid.updatedAt > before);
  assert.equal(harness.history.persisted.at(-1)?.updatedAt, mid.updatedAt);

  await harness.lifecycle.send('touch', 'queued one');
  await harness.lifecycle.send('touch', 'queued two');
  const queued = harness.registry.getCanonicalSummary('touch');
  assert.equal(queued?.queuedSends, 2);
  assert.equal(queued?.updatedAt, mid.updatedAt);

  gate.resolve();
  await sending;
  await provider.waitForPrompts(4);
  const after = harness.registry.getCanonicalSummary('touch');
  assert.ok(after !== undefined && after.updatedAt > mid.updatedAt);
  assert.equal(after.interruptReason, undefined);
});

test('interrupt handles idle, streaming, manual compaction, and auto-compaction states', async () => {
  const harness = createHarness();
  const provider = queueCreate(harness, 'stop');
  await harness.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const live = requireLive(harness, 'stop');
  await harness.lifecycle.interrupt('stop');
  assert.equal(interruptCount(harness), 1);
  assert.equal(live.turn.interrupting, false);
  const simulatedTurn = live.turn.beginTypedTurn();
  await harness.lifecycle.interrupt('stop');
  assert.equal(interruptCount(harness), 2);
  assert.equal(live.turn.interrupting, true);
  live.turn.endTypedTurn(simulatedTurn);
  live.turn.settle();
  live.turn.clearStop();
  live.compacting = true;
  live.turn.clearPending();
  live.turn.queueSend({ text: 'drop', order: 0 });
  await harness.lifecycle.interrupt('stop');
  assert.equal(interruptCount(harness), 2);
  assert.deepEqual(live.turn.pendingSends, []);
  live.compacting = false;
  live.autoCompacting = true;
  await harness.lifecycle.interrupt('stop');
  assert.equal(interruptCount(harness), 3);
  assert.equal(live.autoCompacting, false);
  assert.equal(
    harness.calls.some((call) => call.method === 'watchdog.clear' && call.args[0] === 'stop'),
    true,
  );

  const rejected = createHarness();
  const rejectingProvider = new RejectingInterruptSession('rejected-stop', {}, rejected.calls);
  rejected.runtime.createQueue.push(rejectingProvider);
  await rejected.lifecycle.create(createCommand());
  await rejectingProvider.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const rejectedLive = requireLive(rejected, 'rejected-stop');
  rejectedLive.autoCompacting = true;
  await assert.rejects(rejected.lifecycle.interrupt('rejected-stop'), /interrupt rejected/);
  assert.equal(rejectedLive.turn.interrupting, false);
  assert.equal(rejectedLive.autoCompacting, true);
  assert.equal(
    rejected.calls.some(
      (call) => call.method === 'watchdog.clear' && call.args[0] === 'rejected-stop',
    ),
    false,
  );

  const aliased = createHarness([summary('stable-stop', 'provider-stop')]);
  queueLoad(aliased, 'provider-stop');
  await aliased.lifecycle.resume('stable-stop');
  const aliasedLive = requireLive(aliased, 'provider-stop');
  aliasedLive.autoCompacting = true;
  aliased.calls.length = 0;
  await aliased.lifecycle.interrupt('provider-stop');
  assert.equal(
    aliased.calls.some(
      (call) => call.method === 'watchdog.clear' && call.args[0] === 'stable-stop',
    ),
    true,
  );
});

test('resuming an already-live session does not reload or persist it', async () => {
  const harness = createHarness();
  const provider = queueCreate(harness, 'live');
  await harness.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  harness.calls.length = 0;
  harness.events.length = 0;
  harness.history.persisted.length = 0;
  await harness.lifecycle.resume('live');
  assert.equal(harness.runtime.loadCalls.length, 0);
  assert.equal(harness.history.persisted.length, 0);
  assert.deepEqual(
    harness.events.map((event) => event.type),
    ['session.created'],
  );
  assert.equal(harness.calls.filter((call) => call.method === 'context.refresh').length, 1);
  assert.deepEqual(
    harness.calls
      .filter((call) =>
        [
          'mcp.start',
          'loadSession',
          'autoCompaction.arm',
          'onNotification',
          'syncSummaries',
        ].includes(call.method),
      )
      .map((call) => call.method),
    [],
  );
});

test('create and resume abandon in-flight opens when shutdown admission closes', async () => {
  const creating = createHarness();
  let releaseCreateLimit: (limit: number) => void = () => undefined;
  creating.setCompactionLimit(
    () =>
      new Promise<number>((resolve) => {
        releaseCreateLimit = resolve;
      }),
  );
  const create = creating.lifecycle.create(createCommand());
  await new Promise<void>((resolve) => setImmediate(resolve));
  creating.setShutdownStarted(true);
  releaseCreateLimit(800);
  await create;
  assert.equal(creating.runtime.createCalls.length, 0);
  assert.equal(creating.registry.liveSessionsSnapshot().length, 0);
  assert.equal(creating.calls.filter((call) => call.method === 'autoCompaction.arm').length, 0);
  assert.equal(
    creating.events.some((event) => event.type === 'error'),
    false,
  );

  const historical = summary('resume-stable', 'resume-provider');
  const resuming = createHarness([historical]);
  const provider = queueLoad(resuming, 'resume-provider');
  let releaseResumeLimit: (limit: number) => void = () => undefined;
  const loaded = new Promise<void>((atLimit) => {
    resuming.setCompactionLimit(
      () =>
        new Promise<number>((resolve) => {
          releaseResumeLimit = resolve;
          atLimit();
        }),
    );
  });
  const resume = resuming.lifecycle.resume('resume-stable');
  await loaded;
  assert.equal(resuming.runtime.loadCalls.length, 1);
  resuming.setShutdownStarted(true);
  releaseResumeLimit(800);
  assert.equal(await resume, undefined);
  assert.equal(resuming.registry.liveSessionsSnapshot().length, 0);
  assert.equal(resuming.calls.filter((call) => call.method === 'autoCompaction.arm').length, 0);
  assert.equal(
    resuming.calls.filter(
      (call) => call.method === 'session.close' && call.args[0] === provider.sessionId,
    ).length,
    1,
  );
  assert.equal(
    resuming.events.some((event) => event.type === 'error'),
    false,
  );
});

test('close cancels a cold provider-id resume when readiness reveals its stable app identity', async () => {
  const historical: SessionSummary[] = [];
  const h = createHarness(historical);
  let release: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.setHistoryWait(() => ready);
  queueLoad(h, 'design-native');
  const resume = h.lifecycle.resume('design-native');
  assert.equal(h.runtime.loadCalls.length, 0);
  const closing = h.lifecycle.close('design-app');
  historical.push(summary('design-app', 'design-native', { sessionPurpose: 'design' }));
  release();
  await closing;
  assert.equal(await resume, undefined);
  assert.equal(h.runtime.loadCalls.length, 0);
  assert.equal(h.registry.getLive('design-app'), undefined);
  assert.equal(
    h.events.some((event) => event.type === 'session.created'),
    false,
  );
  assert.equal(
    h.calls.some((call) => call.method === 'mcp.start'),
    false,
  );
});

test('failed process cleanup preserves the provider and allows closing to retry', async () => {
  const h = createHarness([summary('owned')]);
  queueLoad(h, 'owned');
  await h.lifecycle.resume('owned');
  const live = requireLive(h, 'owned');
  h.calls.length = 0;
  h.setProcessKiller(() => Promise.reject(new Error('ps unavailable')));

  await assert.rejects(h.lifecycle.close('owned'), /ps unavailable/);
  assert.equal(h.registry.getLive('owned'), live);
  assert.equal(live.turn.closeMode, undefined);
  assert.equal(live.closePromise, undefined);
  assert.equal(
    h.calls.some((call) => call.method === 'session.close'),
    false,
  );
  await assert.rejects(h.lifecycle.closeAll(), /ps unavailable/);
  assert.equal(h.calls.filter((call) => call.method === 'processes.killSession').length, 2);
  assert.equal(h.registry.getLive('owned'), live);

  h.setProcessKiller(() => Promise.resolve());
  await h.lifecycle.close('owned');
  assert.equal(h.registry.getLive('owned'), undefined);
  assert.equal(h.calls.filter((call) => call.method === 'session.close').length, 1);
});

test('close settles streaming output before releasing the transcript writer', async () => {
  const order: string[] = [];
  const h = createHarness([], undefined, {
    settleStreaming: (appSessionId, sourceSessionId) => {
      order.push(`settle:${appSessionId}:${sourceSessionId}`);
      return Promise.resolve();
    },
    forgetProviderTranscript: (appSessionId) => {
      order.push(`release:${appSessionId}`);
    },
  });
  const provider = queueCreate(h, 'owner');
  await h.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);

  await h.lifecycle.close('owner');

  assert.deepEqual(order, ['settle:owner:owner', 'release:owner']);
});

test('close follows ownership order and closeAll closes its initial snapshot', async () => {
  const harness = createHarness();
  const provider = new CallbackCloseSession('owner', harness.calls, () => {
    assert.ok(harness.registry.getLive('owner'));
    return Promise.resolve();
  });
  harness.runtime.createQueue.push(provider);
  await harness.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  requireLive(harness, 'owner');
  const child = new FakeFactorySession('child', {}, harness.calls);
  const unsubscribeChild = child.onNotification(() => undefined);
  harness.setChildCloser(async () => {
    unsubscribeChild();
    await child.close();
  });
  harness.calls.length = 0;
  await harness.lifecycle.close('owner');
  const closeTrace = harness.calls
    .filter((call) =>
      [
        'unsubscribe',
        'session.close',
        'mcp.close',
        'browser.close',
        'compaction.forgetSession',
        'runtimeCaches.clear',
      ].includes(call.method),
    )
    .map((call) => `${call.method}:${String(call.args[0] ?? '')}`);
  assert.deepEqual(closeTrace, [
    'unsubscribe:child',
    'session.close:child',
    'compaction.forgetSession:owner',
    'unsubscribe:owner',
    'mcp.close:mcp-1',
    'unsubscribe:owner',
    'session.close:owner',
    'browser.close:owner',
    'runtimeCaches.clear:owner',
  ]);
  assert.deepEqual(harness.forgettingAfterUnregister, [true]);
  assert.deepEqual(harness.eventFlowForgettingAfterUnregister, [true]);
  assert.deepEqual(harness.missionForgettingAfterUnregister, [true]);
  assert.equal(harness.registry.getLive('owner'), undefined);
  assert.ok(
    harness.calls.findIndex((call) => call.method === 'missionControl.forget') <
      harness.calls.findIndex((call) => call.method === 'session.closed'),
  );
  assert.ok(
    harness.calls.findIndex((call) => call.method === 'pendingSettings.forget') <
      harness.calls.findIndex((call) => call.method === 'session.closed'),
  );
  const ownerList = harness.events.findLast((event) => event.type === 'sessions.list');
  assert.equal(
    ownerList?.sessions.some((session) => session.appSessionId === 'owner'),
    false,
  );

  const all = createHarness();
  let registerLate = (): Promise<void> => Promise.resolve();
  const first = new CallbackCloseSession('first', all.calls, () => registerLate());
  all.runtime.createQueue.push(first);
  const second = queueCreate(all, 'second');
  await all.lifecycle.create(createCommand());
  await first.waitForPrompts(1);
  await all.lifecycle.create(createCommand());
  await second.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  registerLate = async () => {
    const late = queueCreate(all, 'late');
    await all.lifecycle.create(createCommand());
    await late.waitForPrompts(1);
  };
  await all.lifecycle.closeAll();
  assert.deepEqual(
    all.calls.filter((call) => call.method === 'session.close').map((call) => call.args[0]),
    ['first', 'second'],
  );
  assert.deepEqual(
    all.registry.liveSessionsSnapshot().map((session) => session.summary.appSessionId),
    ['late'],
  );
  await all.lifecycle.closeAll();
  assert.equal(all.registry.liveSessionsSnapshot().length, 0);
});

test('closeAll kills every session in one pass before the concurrent closes', async () => {
  const h = createHarness();
  const first = queueCreate(h, 'first');
  await h.lifecycle.create(createCommand());
  await first.waitForPrompts(1);
  const second = queueCreate(h, 'second');
  await h.lifecycle.create(createCommand());
  await second.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  h.calls.length = 0;

  await h.lifecycle.closeAll();

  // Shutdown is on a budget the sidecar force-exits: the kill grace has to be
  // paid once for all sessions, not once per session. Each close still kills
  // its own (a single close has no other owner), which is a no-op by then.
  const calls = h.calls
    .filter((call) => call.method === 'processes.killSession' || call.method === 'session.close')
    .map((call) => `${call.method === 'session.close' ? 'close' : 'kill'}:${String(call.args[0])}`);
  assert.deepEqual(calls.slice(0, 2), ['kill:first', 'kill:second']);
  const firstClose = calls.findIndex((call) => call.startsWith('close:'));
  assert.ok(firstClose >= 2, 'no close starts before the shared kill pass completes');
  assert.equal(calls.filter((call) => call === 'close:first').length, 1);
  assert.equal(calls.filter((call) => call === 'close:second').length, 1);
});

test('closeAll expires Canvas leases before process cleanup, even when a kill fails', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'shutdown-lease');
  const first = provider.deferNextStream();
  const second = provider.deferNextStream();
  await h.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await h.lifecycle.send('shutdown-lease', 'pinned', undefined, undefined, pinned('dsg_one'));
  first.resolve();
  await provider.waitForPrompts(2);
  const scope = turnLease(h, 'shutdown-lease');

  let started = (): void => undefined;
  const killing = new Promise<void>((resolve) => {
    started = resolve;
  });
  let releaseKill = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    releaseKill = resolve;
  });
  h.setProcessKiller(async () => {
    started();
    await held;
    throw new Error('kill failed');
  });
  h.setShutdownStarted(true);
  const closing = h.lifecycle.closeAll();
  await killing;
  assert.throws(() => h.canvasTurns.requireScope(scope.scopeId), { code: 'invalid_input' });

  releaseKill();
  await assert.rejects(closing, /kill failed/);
  assert.throws(() => h.canvasTurns.requireScope(scope.scopeId), { code: 'invalid_input' });
  h.setProcessKiller(() => Promise.resolve());
  second.resolve();
  await h.lifecycle.close('shutdown-lease');
});

test('close waits for the authoritative post-close session list', async () => {
  const harness = createHarness();
  const provider = queueCreate(harness, 'await-list');
  await harness.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);

  let releaseList = (): void => undefined;
  const listReady = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  harness.setEmitSessionList(() => listReady);

  let closed = false;
  const closing = harness.lifecycle.close('await-list').then(() => {
    closed = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(closed, false);

  releaseList();
  await closing;
  assert.equal(closed, true);
});

test('closeAll marks its full snapshot before cleanup, and a direct close joins it', async () => {
  const harness = createHarness();
  let releaseFirst = (): void => undefined;
  let releaseSecond = (): void => undefined;
  const first = new CallbackCloseSession(
    'first-marked',
    harness.calls,
    () =>
      new Promise<void>((resolve) => {
        releaseFirst = resolve;
      }),
  );
  const second = new CallbackCloseSession(
    'second-marked',
    harness.calls,
    () =>
      new Promise<void>((resolve) => {
        releaseSecond = resolve;
      }),
  );
  harness.runtime.createQueue.push(first, second);
  await harness.lifecycle.create(createCommand());
  await first.waitForPrompts(1);
  await harness.lifecycle.create(createCommand());
  await second.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));

  const closingAll = harness.lifecycle.closeAll();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const firstLive = harness.registry.getLive('first-marked');
  const secondLive = harness.registry.getLive('second-marked');
  assert.equal(firstLive?.turn.closeMode, 'discard-pending');
  assert.equal(secondLive?.turn.closeMode, 'discard-pending');
  assert.ok(secondLive?.closePromise);

  // The sessions close concurrently: the second close does not wait on the
  // first, and a direct close joins the in-flight one instead of duplicating it.
  const directSecond = harness.lifecycle.close('second-marked');
  releaseSecond();
  await directSecond;
  assert.equal(harness.registry.getLive('second-marked'), undefined);
  assert.equal(harness.registry.getLive('first-marked')?.turn.closeMode, 'discard-pending');

  releaseFirst();
  await closingAll;
  for (const appSessionId of ['first-marked', 'second-marked']) {
    assert.equal(
      harness.calls.filter(
        (call) => call.method === 'session.close' && call.args[0] === appSessionId,
      ).length,
      1,
    );
  }
});

test('closeAll records a cleanup failure and still closes later sessions', async () => {
  const harness = createHarness();
  const first = new RejectingCloseSession('first-rejecting', {}, harness.calls);
  const second = new FakeFactorySession('second-after-rejection', {}, harness.calls);
  harness.runtime.createQueue.push(first, second);
  await harness.lifecycle.create(createCommand());
  await first.waitForPrompts(1);
  await harness.lifecycle.create(createCommand());
  await second.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));

  await assert.rejects(harness.lifecycle.closeAll(), /close failed: first-rejecting/);
  assert.deepEqual(
    harness.calls.filter((call) => call.method === 'session.close').map((call) => call.args[0]),
    ['first-rejecting', 'second-after-rejection'],
  );
  assert.equal(harness.registry.liveSessionsSnapshot().length, 0);
});

test('closing an active session discards queued sends without stopping its draining turn', async (t) => {
  const harness = createHarness();
  const provider = queueCreate(harness, 'closing');
  const gate = provider.deferNextStream();
  await harness.lifecycle.create(createCommand('active'));
  await provider.waitForPrompts(1);
  await harness.lifecycle.send('closing', 'queued');
  const live = requireLive(harness, 'closing');
  const turn = live.turn.turnPromise;
  assert.ok(turn);
  t.mock.method(provider, 'close', async () => {
    harness.calls.push({ target: 'cleanup', method: 'session.close', args: ['closing'] });
  });

  await harness.lifecycle.close('closing');
  assert.equal(live.turn.streaming, true);
  assert.equal(live.turn.summaryFields(false).streaming, true);
  gate.resolve();
  await turn;

  assert.equal(live.turn.streaming, false);
  assert.deepEqual(provider.prompts, ['active']);
  assert.deepEqual(live.turn.pendingSends, []);
  assert.equal(harness.runtime.loadCalls.length, 0);
  assert.equal(harness.registry.getLive('closing'), undefined);
});

test('concurrent close waits for cleanup and discard overrides queue preservation', async () => {
  const harness = createHarness();
  let finishProviderClose: () => void = () => undefined;
  const provider = new CallbackCloseSession(
    'concurrent-close',
    harness.calls,
    () =>
      new Promise<void>((resolve) => {
        finishProviderClose = resolve;
      }),
  );
  harness.runtime.createQueue.push(provider);
  await harness.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const live = requireLive(harness, 'concurrent-close');
  live.turn.clearPending();
  live.turn.queueSend({ text: 'preserve unless user closes', order: 0 });

  const preserving = harness.lifecycle.close('concurrent-close', 'preserve-pending');
  await new Promise<void>((resolve) => setImmediate(resolve));
  let discardSettled = false;
  const discarding = harness.lifecycle.close('concurrent-close').then(() => {
    discardSettled = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(discardSettled, false);
  assert.equal(live.turn.closeMode, 'discard-pending');
  assert.deepEqual(live.turn.pendingSends, []);
  finishProviderClose();
  await Promise.all([preserving, discarding]);
  assert.equal(harness.registry.getLive('concurrent-close'), undefined);
});

test('accepted settings stay durable through resume and precede first-send application', async () => {
  const saved = summary('app-pending', 'provider-pending', {
    modelId: 'model-saved',
    reasoningEffort: ReasoningEffort.Low,
  });
  const harness = createHarness([saved]);
  const provider = new FakeFactorySession('provider-pending', {}, harness.calls, {
    settings: { modelId: 'model-saved', reasoningEffort: ReasoningEffort.Low },
  });
  queueLoad(harness, 'provider-pending', provider);
  const pending = {
    modelId: 'model-pending',
    reasoningEffort: ReasoningEffort.High,
  };
  harness.setProjection(pending);
  await harness.lifecycle.resume('app-pending');
  assert.equal(harness.registry.getCanonicalSummary('app-pending')?.modelId, 'model-pending');
  assert.equal(harness.registry.resolveSummary('app-pending')?.modelId, 'model-pending');
  assert.equal(harness.registry.listSummaries().sessions[0]?.reasoningEffort, ReasoningEffort.High);
  assert.equal(harness.history.persisted.at(-1)?.modelId, 'model-pending');
  assert.equal(
    harness.events.find((event) => event.type === 'session.created')?.session.modelId,
    'model-pending',
  );
  const replaced = await harness.registry.replaceProvider('app-pending', 'provider-next');
  assert.equal(replaced?.modelId, 'model-pending');
  assert.equal(harness.history.persisted.at(-1)?.modelId, 'model-pending');
  harness.setPendingApply(async (appSessionId) => {
    await provider.updateSettings(pending);
    harness.registry.updateSummary(appSessionId, pending);
    return true;
  });
  await harness.lifecycle.send('app-pending', 'apply now');
  assert.deepEqual(provider.settings, [{ autonomyLevel: 'off' }, pending]);
  assert.deepEqual(provider.prompts, ['apply now']);
  const settingsCall = harness.calls.findIndex((call) => call.method === 'updateSettings');
  const streamCall = harness.calls.findIndex(
    (call) => call.method === 'stream' && call.args[1] === 'apply now',
  );
  assert.ok(settingsCall >= 0 && settingsCall < streamCall);
  assert.equal(harness.registry.getCanonicalSummary('app-pending')?.modelId, 'model-pending');
  assert.equal(harness.history.persisted.at(-1)?.reasoningEffort, ReasoningEffort.High);

  const failed = createHarness([saved]);
  const failedProvider = new FakeFactorySession('provider-pending', {}, failed.calls, {
    settings: { modelId: 'model-saved', reasoningEffort: ReasoningEffort.Low },
  });
  queueLoad(failed, 'provider-pending', failedProvider);
  failed.setProjection(pending);
  await failed.lifecycle.resume('app-pending');
  failed.setPendingApply(() => Promise.resolve(false));
  await failed.lifecycle.send('app-pending', 'must not stream');
  assert.deepEqual(failedProvider.prompts, []);
  assert.equal(failed.registry.getCanonicalSummary('app-pending')?.modelId, 'model-pending');
  assert.equal(failed.registry.resolveSummary('app-pending')?.modelId, 'model-pending');
});

test('a session tracks its provider pid and close kills its processes while the provider is their parent', async () => {
  const h = createHarness();
  h.setMcpConfigs([
    { name: 'local', command: 'npx', args: ['-y', 'some-mcp'], env: {} },
    { name: 'remote', type: 'http', url: 'https://mcp.example', headers: [] },
  ]);
  const provider = queueCreate(h, 'created-pid');
  h.runtime.processIds.set('created-pid', 4321);
  h.setChildCloser((appSessionId) => {
    h.calls.push({ target: 'cleanup', method: 'children.close', args: [appSessionId] });
    return Promise.resolve();
  });
  await h.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);

  await h.lifecycle.close('created-pid');

  assert.deepEqual(
    h.calls
      .filter(
        (call) =>
          call.method.startsWith('processes.') ||
          call.method === 'children.close' ||
          call.method === 'session.close',
      )
      .map((call) => [call.method, ...call.args]),
    [
      // Configured stdio MCP servers are the session's own processes, not leaks.
      ['processes.setIgnoredCommands', 'created-pid'],
      ['processes.track', 'created-pid', 4321],
      // The kill has to precede every provider close of the session: once
      // `droid` exits, its dev servers are reparented and no longer reachable
      // from its pid. Child runtimes are tracked under the same session id, so
      // their servers go with this one call too.
      ['processes.killSession', 'created-pid'],
      ['children.close', 'created-pid'],
      ['session.close', 'created-pid'],
      ['processes.untrack', 4321],
    ],
  );
  assert.equal(h.isIgnoredCommand('created-pid', 'npx -y some-mcp --stdio'), true);
  assert.equal(h.isIgnoredCommand('created-pid', 'node /w/node_modules/.bin/vite'), false);

  const resumed = createHarness([summary('app-2', 'provider-2')]);
  queueLoad(resumed, 'provider-2');
  resumed.runtime.processIds.set('provider-2', 991);
  await resumed.lifecycle.resume('app-2');
  assert.deepEqual(
    resumed.calls.filter((call) => call.method === 'processes.track').map((call) => call.args),
    [['app-2', 991]],
  );
});

test('scheduled delivery resumes the exact historical provider and waits for a runtime acknowledgement', async () => {
  const harness = createHarness([summary('scheduled-app', 'scheduled-provider')]);
  const provider = queueLoad(harness, 'scheduled-provider');
  const turn = provider.deferNextStream();
  const delivery = harness.lifecycle.deliverScheduled(
    'scheduled-app',
    'scheduled prompt',
    () => true,
  );
  await provider.waitForPrompts(1);
  assert.deepEqual(provider.prompts, ['scheduled prompt']);
  assert.equal(harness.runtime.loadCalls.length, 1);
  assert.equal(requireLive(harness, 'scheduled-app').turn.streaming, true);
  turn.resolve();
  const receipt = await delivery;
  assert.equal(receipt.status, 'accepted');
  if (receipt.status === 'accepted') await receipt.settled;
  assert.equal(requireLive(harness, 'scheduled-app').turn.streaming, false);
  await harness.lifecycle.closeAll();
});

test('a scheduled delivery reopens a closed chat, prepares it, and sends nothing when that is refused', async () => {
  const harness = createHarness([summary('prepared-app', 'prepared-provider')]);
  const provider = queueLoad(harness, 'prepared-provider');
  const deliver = (refusal?: string) =>
    harness.lifecycle.deliverScheduled('prepared-app', 'after the change', () => true, {
      prepare: () => {
        assert.equal(requireLive(harness, 'prepared-app').session.isClosed, false);
        assert.deepEqual(provider.prompts, []);
        return Promise.resolve(refusal);
      },
    });
  assert.deepEqual(await deliver('Not on its new settings.'), {
    status: 'unavailable',
    error: 'Not on its new settings.',
  });
  const receipt = await deliver();
  assert.equal(receipt.status, 'accepted');
  if (receipt.status === 'accepted') await receipt.settled;
  assert.deepEqual(provider.prompts, ['after the change']);
  await harness.lifecycle.closeAll();
});

test('deliverScheduled forwards deliveryId into the primary turn request and scheduled delivery handle', async () => {
  const seen: { requestId?: string; handleId?: string }[] = [];
  const harness = createHarness([summary('scheduled-del', 'scheduled-del')], undefined, {
    runPrimaryTurn: (_live, request) => {
      seen.push({ requestId: request.deliveryId, handleId: request.delivery?.deliveryId });
      request.delivery?.accepted();
      return Promise.resolve();
    },
  });
  queueLoad(harness, 'scheduled-del');
  const receipt = await harness.lifecycle.deliverScheduled(
    'scheduled-del',
    'check status',
    () => true,
    { deliveryId: 'del-lifecycle-1' },
  );
  assert.equal(receipt.status, 'accepted');
  if (receipt.status === 'accepted') await receipt.settled;
  assert.deepEqual(seen, [{ requestId: 'del-lifecycle-1', handleId: 'del-lifecycle-1' }]);
  await harness.lifecycle.closeAll();
});

test('deliverScheduled cancels when Stop completes during pending settings or settings mutations before dispatch', async () => {
  for (const stage of ['applyPending', 'waitMutations'] as const) {
    const id = `stop-during-${stage}`;
    const harness = createHarness([summary(id, id, { provider: 'claude' })]);
    const provider = new FakeFactorySession(id, {}, harness.calls);
    harness.setProvider(harnessResumeProvider(harness, provider, 'claude'));
    await harness.lifecycle.resume(id);

    let releaseSettings: () => void = () => undefined;
    if (stage === 'applyPending') {
      harness.setPendingApply(
        () =>
          new Promise<boolean>((resolve) => {
            releaseSettings = () => resolve(true);
          }),
      );
    } else {
      harness.setSettingsWait(
        () =>
          new Promise<void>((resolve) => {
            releaseSettings = resolve;
          }),
      );
    }

    const pending = harness.lifecycle.deliverScheduled(id, 'must not run after Stop', () => true, {
      deliveryId: `del-${id}`,
    });
    await new Promise((resolve) => setImmediate(resolve));
    // Interrupt starts and finishes before settings settle, so live.turn.interrupting is cleared again.
    await harness.lifecycle.interrupt(id);
    releaseSettings();

    assert.deepEqual(await pending, { status: 'cancelled' }, stage);
    assert.deepEqual(provider.prompts, [], stage);
    await harness.lifecycle.closeAll();
  }
});

test('scheduled delivery waits outside pendingSends for turns, compaction, interactions and ready user sends', async () => {
  const harness = createHarness([
    summary('scheduled-busy', 'scheduled-busy', { provider: 'claude' }),
  ]);
  const provider = new FakeFactorySession('scheduled-busy', {}, harness.calls);
  harness.setProvider(harnessResumeProvider(harness, provider, 'claude'));
  await harness.lifecycle.resume('scheduled-busy');
  const live = requireLive(harness, 'scheduled-busy');
  const busy = async () => {
    assert.deepEqual(
      await harness.lifecycle.deliverScheduled('scheduled-busy', 'must wait', () => true),
      { status: 'busy', retryOn: 'target' },
    );
    assert.deepEqual(provider.prompts, []);
  };
  let simulatedTurn = live.turn.beginTypedTurn();
  await busy();
  live.turn.endTypedTurn(simulatedTurn);
  live.turn.settle();
  live.compacting = true;
  await busy();
  live.compacting = false;
  live.autoCompacting = true;
  await busy();
  live.autoCompacting = false;
  harness.setPendingInteractions(true);
  await busy();
  harness.setPendingInteractions(false);
  live.turn.queueSend({ text: 'user prompt', order: 0 });
  await busy();
  assert.deepEqual(
    live.turn.pendingSends.map((pending) => pending.text),
    ['user prompt'],
  );
  live.turn.clearPending();
  harness.setSettingsWait(() => {
    simulatedTurn = live.turn.beginTypedTurn();
    return Promise.resolve();
  });
  await busy();
  assert.deepEqual(
    live.turn.pendingSends,
    [],
    'a settings race must not detach the delivery receipt',
  );
  live.turn.endTypedTurn(simulatedTurn);
  live.turn.settle();
  let current = true;
  harness.setSettingsWait(() => {
    current = false;
    live.turn.beginTypedTurn();
    return Promise.resolve();
  });
  assert.deepEqual(
    await harness.lifecycle.deliverScheduled('scheduled-busy', 'withdrawn', () => current),
    { status: 'cancelled' },
  );
  assert.deepEqual(live.turn.pendingSends, []);
  await harness.lifecycle.closeAll();
});

test('an old typed turn cannot close the replacement runtime event source', async () => {
  const rows: TranscriptEvent[] = [];
  const flow = new SessionEventFlow({
    appendTranscript: (event) => rows.push(event),
    flushTranscript: () => undefined,
    applySideEffects: () => undefined,
    resolveChildScope: () => undefined,
    recordUsage: () => undefined,
  });
  const oldTurn = turnGate();
  const replacementTurn = turnGate();
  let waiting = oldTurn.promise;
  const h = createHarness([summary('replaced')], undefined, {
    eventFlow: flow,
    forgetEventFlow: (id) => flow.forgetSession(id),
    cancelSecrets: () => undefined,
    runPrimaryTurn: (live) => {
      flow.beginTurn(live.summary.appSessionId, live.summary.appSessionId);
      return waiting;
    },
  });
  queueLoad(h, 'replaced');
  await h.lifecycle.resume('replaced');
  const oldSend = h.lifecycle.send('replaced', 'old');
  await new Promise((resolve) => setImmediate(resolve));
  await h.lifecycle.close('replaced');
  queueLoad(h, 'replaced');
  await h.lifecycle.resume('replaced');
  waiting = replacementTurn.promise;
  const newSend = h.lifecycle.send('replaced', 'replacement');
  await new Promise((resolve) => setImmediate(resolve));
  oldTurn.resolve();
  await oldSend;
  flow.apply('replaced', 'replaced', 'primary', {
    transcript: {
      id: 'replacement-reply',
      appSessionId: 'replaced',
      sourceSessionId: 'replaced',
      role: 'primary',
      ts: 1,
      kind: 'text',
      text: 'replacement reply',
    },
  });
  assert.deepEqual(
    rows.map((row) => row.text),
    ['replacement reply'],
  );
  assert.equal(requireLive(h, 'replaced').turn.streaming, true);
  replacementTurn.resolve();
  await newSend;
  await h.lifecycle.closeAll();
});

test('Droid reports a crash once when an interactive turn refuses dispatch during setup', async () => {
  const errors: string[] = [];
  const setup = turnGate();
  const entered = turnGate();
  const h = createHarness([summary('chat', 'chat')], undefined, {
    appendError: (_id, message) => errors.push(message),
    runPrimaryTurn: async (live, { prompt }) => {
      const typed = live.turn.typedTurn;
      assert.ok(typed);
      entered.resolve();
      await setup.promise;
      for await (const event of live.session.stream(prompt, undefined, false, () => {
        typed.refused = live.session.isClosed;
        return !typed.refused;
      }))
        assert.fail(JSON.stringify(event));
    },
  });
  const session = queueLoad(h, 'chat');
  await h.lifecycle.resume('chat');
  const live = requireLive(h, 'chat');
  const sending = h.lifecycle.send('chat', 'interactive');
  await entered.promise;
  h.runtime.emitProcessExit(session, new Error('Droid crashed'));
  await live.session.closed;
  setup.resolve();
  await Promise.all([sending, live.providerClosePromise]);
  const message = 'Droid crashed. The chat reopens with your next message.';
  assert.deepEqual(session.prompts, []);
  assert.deepEqual(errors, [message]);
  assert.deepEqual(
    h.events.filter((e) => e.type === 'error'),
    [{ type: 'error', appSessionId: 'chat', message }],
  );
});

test('a refused typed reservation leaves completion to the delegated reply that flushed first', async () => {
  const ended: unknown[] = [];
  const setup = turnGate();
  const h = createHarness([summary('overlap', 'overlap', { provider: 'claude' })], undefined, {
    onTurnEnded: (_live, turn) => ended.push(turn),
    runPrimaryTurn: async (live) => {
      await setup.promise;
      const typed = live.turn.typedTurn;
      assert.ok(typed);
      typed.refused = true;
    },
  });
  const base = harnessResumeProvider(h, new FakeFactorySession('overlap', {}, h.calls), 'claude');
  let delegated: (running: boolean, end?: DelegatedTurnEnd) => void = () =>
    assert.fail('no listener');
  h.setProvider({
    ...base,
    resume: async (id, input) => ({
      ...(await base.resume(id, input)),
      onDelegatedTurn: (listener) => {
        delegated = listener;
        return () => undefined;
      },
    }),
  });
  await h.lifecycle.resume('overlap');
  const sending = h.lifecycle.send('overlap', 'typed');
  await new Promise((resolve) => setImmediate(resolve));
  const live = requireLive(h, 'overlap');
  delegated(true);
  const reply = live.turn.delegatedTurn;
  assert.ok(reply);
  delegated(false, { status: 'completed' });
  await live.turn.delegatedTurnSettled;
  setup.resolve();
  await sending;
  assert.deepEqual(ended, [reply]);
});

test('typed preparation waits for delegated flush without losing its prompt or draining concurrently', async () => {
  const stored = turnGate();
  const flushed = turnGate();
  const rows: string[] = [];
  const recordPrompt = (_id: string, prompt: string) => {
    rows.push(prompt);
    return stored.promise;
  };
  let providerRunning = false;
  let delegated: (running: boolean, end?: DelegatedTurnEnd) => void = () =>
    assert.fail('no listener');
  const h = createHarness([summary('overlap', 'overlap', { provider: 'claude' })], undefined, {
    settleStreaming: () => flushed.promise,
    runPrimaryTurn: (live, request) =>
      runPrimaryTurn(
        {
          eventFlow: { beginTurn: () => undefined, apply: () => undefined },
          context: {
            beginTurn: () => undefined,
            startPolling: () => undefined,
            stopPolling: () => undefined,
            refresh: () => Promise.resolve(),
          },
          timeline: {
            recordPrompt,
            announcePrompt: recordPrompt,
            settleStreaming: () => Promise.resolve(),
            appendStatus: () => undefined,
            appendError: () => undefined,
          },
          contextTarget: () => undefined,
          isCurrent: (current) =>
            h.registry.getLive('overlap') === current && !current.turn.closeMode,
          applyDesignToolPolicy: () => Promise.resolve(true),
          updateSummary: (id, patch) => {
            h.registry.updateSummary(id, patch);
          },
          emitError: () => assert.fail('unexpected turn error'),
        },
        live,
        request,
      ),
  });
  const fake = new FakeFactorySession('overlap', {}, h.calls);
  const typed = fake.deferNextStream();
  const base = harnessResumeProvider(h, fake, 'claude');
  h.setProvider({
    ...base,
    resume: async (id, input) => {
      const resumed = await base.resume(id, input);
      return {
        ...resumed,
        onDelegatedTurn: (listener) => {
          delegated = listener;
          return () => undefined;
        },
        stream: async function* (prompt, mentions) {
          if (providerRunning) throw new Error('provider turn still running');
          yield* resumed.stream(prompt, mentions);
        },
      };
    },
  });
  await h.lifecycle.resume('overlap');
  const sending = h.lifecycle.send('overlap', 'typed');
  await new Promise((resolve) => setImmediate(resolve));
  providerRunning = true;
  delegated(true);
  await h.lifecycle.send('overlap', 'queued', undefined, 'queued');
  stored.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fake.prompts, []);
  providerRunning = false;
  delegated(false, { status: 'completed' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requireLive(h, 'overlap').turn.streaming, true);
  assert.deepEqual(fake.prompts, []);
  flushed.resolve();
  await fake.waitForPrompts(1);
  assert.deepEqual(fake.prompts, ['typed']);
  assert.deepEqual(
    requireLive(h, 'overlap').turn.pendingSends.map((prompt) => prompt.text),
    ['queued'],
  );
  await h.lifecycle.send('overlap', 'second');
  await h.lifecycle.send('overlap', 'third');
  const next = fake.deferNextStream();
  const interrupt = fake.deferNextInterrupt();
  const sendingNow = h.lifecycle.sendNow('overlap', 'queued');
  delegated(true);
  delegated(false, { status: 'interrupted' });
  typed.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fake.prompts, ['typed']);
  interrupt.resolve();
  await sendingNow;
  await sending;
  await fake.waitForPrompts(2);
  assert.deepEqual(fake.prompts, ['typed', 'queued']);
  next.resolve();
  await fake.waitForPrompts(4);
  await requireLive(h, 'overlap').turn.turnPromise;
  assert.deepEqual(fake.prompts, ['typed', 'queued', 'second', 'third']);
  assert.deepEqual(rows, ['typed', 'queued', 'second', 'third']);
  assert.equal(requireLive(h, 'overlap').turn.streaming, false);
  await h.lifecycle.closeAll();
});

test('scheduled delivery rejects unknown IDs and discards settings results after cancellation or provider replacement', async () => {
  const harness = createHarness([summary('scheduled-race')]);
  const provider = queueLoad(harness, 'scheduled-race');
  assert.equal(
    (await harness.lifecycle.deliverScheduled('deleted', 'never create', () => true)).status,
    'unavailable',
  );
  assert.equal(harness.runtime.loadCalls.length, 0);
  await harness.lifecycle.resume('scheduled-race');
  let apply: (value: boolean) => void = () => undefined;
  harness.setPendingApply(
    () =>
      new Promise<boolean>((resolve) => {
        apply = resolve;
      }),
  );
  let current = true;
  const canceled = harness.lifecycle.deliverScheduled('scheduled-race', 'canceled', () => current);
  current = false;
  apply(true);
  assert.equal((await canceled).status, 'cancelled');
  const replaced = harness.lifecycle.deliverScheduled('scheduled-race', 'stale', () => true);
  const live = requireLive(harness, 'scheduled-race');
  live.session = new DroidProviderSession(
    'scheduled-race',
    new FakeFactorySession('replacement', {}, harness.calls),
    harness.runtime,
  );
  apply(true);
  assert.equal((await replaced).status, 'unavailable');
  assert.deepEqual(provider.prompts, []);
  await harness.lifecycle.closeAll();
});

test('scheduled historical resumes honor the runtime cap without restricting live targets', async () => {
  const summaries = Array.from({ length: 22 }, (_, index) => summary(`bounded-${index}`));
  const harness = createHarness(summaries);
  for (let index = 0; index < 20; index += 1) {
    queueLoad(harness, `bounded-${index}`);
    await harness.lifecycle.resume(`bounded-${index}`);
  }
  assert.deepEqual(
    await harness.lifecycle.deliverScheduled('bounded-20', 'wait for capacity', () => true),
    { status: 'busy', retryOn: 'capacity' },
  );
  assert.equal(harness.runtime.loadCalls.length, 20);
  const live = await harness.lifecycle.deliverScheduled(
    'bounded-0',
    'already resident',
    () => true,
  );
  assert.equal(live.status, 'accepted');
  if (live.status === 'accepted') await live.settled;
  await harness.lifecycle.close('bounded-0');
  const provider = queueLoad(harness, 'bounded-20');
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  harness.setHistoryWait(() => held);
  const delivery = harness.lifecycle.deliverScheduled('bounded-20', 'capacity freed', () => true);
  const extra = harness.lifecycle.deliverScheduled('bounded-21', 'must wait', () => true);
  release();
  try {
    assert.deepEqual(await extra, { status: 'busy', retryOn: 'capacity' });
    const receipt = await delivery;
    assert.equal(receipt.status, 'accepted');
    if (receipt.status === 'accepted') await receipt.settled;
    assert.deepEqual(provider.prompts, ['capacity freed']);
    assert.equal(
      harness.runtime.loadCalls.some((call) => call.sessionId === 'bounded-21'),
      false,
    );
  } finally {
    release();
    await harness.lifecycle.closeAll();
  }
});

test('a resume that fails hands its scheduled runtime slot back without a session closing', async () => {
  const harness = createHarness([
    ...Array.from({ length: 19 }, (_, index) => summary(`held-${index}`)),
    summary('doomed'),
    summary('waiting'),
  ]);
  for (let index = 0; index < 19; index += 1) {
    queueLoad(harness, `held-${index}`);
    await harness.lifecycle.resume(`held-${index}`);
  }
  assert.equal(harness.capacityReleases(), 0);

  // Nineteen resident plus one resume in flight is the whole scheduled budget.
  harness.runtime.loadQueue.set('doomed', [new Error('provider is gone')]);
  const gate = harness.runtime.deferNextLoad();
  const doomed = harness.lifecycle.resume('doomed');
  await harness.runtime.waitForLoad('doomed');
  assert.deepEqual(
    await harness.lifecycle.deliverScheduled('waiting', 'needs a slot', () => true),
    { status: 'busy', retryOn: 'capacity' },
  );

  gate.resolve();
  assert.equal(await doomed, undefined);
  // No session closed, so this callback is the only thing that says a slot is
  // free again; without it a capacity-blocked delivery never retries.
  assert.equal(harness.capacityReleases(), 1);
  await harness.lifecycle.closeAll();
});

test('closing a scheduled target during cold resume invalidates its provisional runtime', async () => {
  const harness = createHarness([summary('cold-close')]);
  const provider = queueLoad(harness, 'cold-close');
  const load = harness.runtime.deferNextLoad();
  const delivery = harness.lifecycle.deliverScheduled('cold-close', 'Do not send', () => true);
  await harness.runtime.waitForLoad('cold-close');
  const closing = harness.lifecycle.close('cold-close');
  load.resolve();
  assert.equal((await delivery).status, 'unavailable');
  await closing;
  assert.equal(harness.registry.getLive('cold-close'), undefined);
  assert.deepEqual(provider.prompts, []);
  assert.ok(
    harness.calls.some((call) => call.method === 'session.close' && call.args[0] === 'cold-close'),
  );

  queueLoad(harness, 'cold-close');
  assert.equal(
    await harness.lifecycle.resume('cold-close'),
    harness.registry.getLive('cold-close'),
  );
  await harness.lifecycle.close('cold-close');
  await harness.lifecycle.close('cold-close');
  queueLoad(harness, 'cold-close');
  assert.equal(
    await harness.lifecycle.resume('cold-close'),
    harness.registry.getLive('cold-close'),
  );
  await harness.lifecycle.closeAll();
});

test('closing a pending fork refuses its first open but permits a later resume', async (t) => {
  const harness = createHarness([summary('unopened-copy', 'provider-copy')]);
  t.after(() => harness.lifecycle.closeAll());
  const provider = queueLoad(harness, 'provider-copy');

  harness.lifecycle.beginForkOpen('provider-copy');
  await harness.lifecycle.close('provider-copy');
  await harness.lifecycle.send('unopened-copy', 'Do not reopen');
  assert.equal(await harness.lifecycle.resume('provider-copy'), undefined);

  assert.equal(harness.registry.getLive('unopened-copy'), undefined);
  assert.equal(harness.runtime.loadCalls.length, 0);
  assert.deepEqual(provider.prompts, []);

  harness.lifecycle.endForkOpen('provider-copy');
  assert.equal(
    await harness.lifecycle.resume('provider-copy'),
    harness.registry.getLive('unopened-copy'),
  );

  harness.lifecycle.beginForkOpen('provider-copy');
  await harness.lifecycle.close('provider-copy');
  await harness.lifecycle.closeAll();
  queueLoad(harness, 'provider-copy');
  assert.equal(
    await harness.lifecycle.resume('provider-copy'),
    harness.registry.getLive('unopened-copy'),
  );
});

test('a cold Claude or OpenCode resume seeds historical billing usage once', async (context) => {
  for (const provider of ['claude', 'opencode'] as const) {
    const appSessionId = `${provider}-chat`;
    const providerSessionId = `${provider}-provider`;
    const h = createHarness([
      summary(appSessionId, providerSessionId, { provider, tokensIn: 100, tokensOut: 40 }),
    ]);
    context.after(() => h.lifecycle.closeAll());
    const session = new FakeFactorySession(providerSessionId, {}, h.calls);
    h.setProvider(harnessResumeProvider(h, session, provider));
    const resumed = await h.lifecycle.resume(appSessionId);
    assert.ok(resumed);
    assert.equal(await h.lifecycle.resume(appSessionId), resumed);
    assert.deepEqual(
      h.calls.filter((call) => call.method === 'context.preserveUsage').map((call) => call.args),
      [[appSessionId, { tokensIn: 100, tokensOut: 40 }]],
    );
  }
});

test('a Claude chat saved before exact versions keeps the version and window it opens on', async (context) => {
  const h = createHarness(
    [
      summary('family', 'family', { provider: 'claude', modelId: 'opus' }),
      summary('default', 'default', { provider: 'claude', modelId: undefined }),
      summary('extended', 'extended', { provider: 'claude', modelId: 'claude-opus-4-6[1m]' }),
      summary('narrow', 'narrow', { provider: 'claude', modelId: 'claude-sonnet-4-6[1m]' }),
      // What a fallback from a 1M model leaves behind.
      summary('fallback', 'fallback', {
        provider: 'claude',
        modelId: 'claude-sonnet-4-6',
        contextWindowTokens: 1_000_000,
      }),
    ],
    undefined,
    {
      providerStatus: () => ({
        provider: 'claude',
        readiness: 'ready',
        defaultModelId: 'claude-sonnet-5-6',
        defaultContextWindowTokens: 1_000_000,
        models: [
          { id: 'claude-opus-5-6', displayName: 'Opus 5.6', alias: 'opus', isCustom: false },
          {
            id: 'claude-opus-4-6',
            displayName: 'Opus 4.6',
            maxContextTokens: 1_000_000,
            isCustom: false,
          },
          {
            id: 'claude-sonnet-4-6',
            displayName: 'Sonnet 4.6',
            maxContextTokens: 200_000,
            isCustom: false,
          },
        ],
      }),
    },
  );
  context.after(() => h.lifecycle.closeAll());
  const launched: unknown[] = [];
  const ids = ['family', 'default', 'extended', 'narrow', 'fallback'];
  for (const id of ids) {
    const session = new FakeFactorySession(id, {}, h.calls);
    h.setProvider(
      harnessResumeProvider(h, session, 'claude', (_id, input) => {
        launched.push([input.modelId, input.contextWindowTokens]);
      }),
    );
    await h.lifecycle.resume(id);
  }
  assert.deepEqual(launched, [
    ['claude-opus-5-6', undefined],
    ['claude-sonnet-5-6', 1_000_000],
    ['claude-opus-4-6', 1_000_000],
    ['claude-sonnet-4-6', undefined],
    ['claude-sonnet-4-6', undefined],
  ]);
  const saved = ids.map((id) => h.registry.getLive(id)?.summary);
  assert.deepEqual(
    saved.map((chat) => [chat?.modelId, chat?.contextWindowTokens]),
    launched,
  );
});

test('Devin resume preserves saved spend through context-only and inference updates without reseeding live runtimes', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'devin-resume-usage-'));
  const executable = join(cwd, 'devin.cjs');
  await writeFile(executable, devinAcpCli, { mode: 0o755 });
  await writeDevinTestCredentials();
  await writeFile(join(cwd, 'persisted-sessions'), 'devin-one\n');
  const previous = process.env.DEVIN_PATH;
  process.env.DEVIN_PATH = executable;
  t.after(async () => {
    await h.lifecycle.closeAll();
    if (previous === undefined) delete process.env.DEVIN_PATH;
    else process.env.DEVIN_PATH = previous;
    await rm(cwd, { recursive: true, force: true });
  });
  const context: SessionContext = new SessionContext({
    get registry() {
      return h.registry;
    },
    get runtime() {
      return h.runtime;
    },
    emit: () => undefined,
    maxContextTokensForSummary: (item) => item.maxContextTokens,
    noteContextWindow: () => undefined,
  });
  const historical = [
    summary('devin-chat', 'devin-one', { provider: 'devin', cwd, tokensIn: 100, tokensOut: 40 }),
  ];
  const h: Harness = createHarness(historical, undefined, { context });
  h.setProvider(new DevinProvider());
  const resumed = await h.lifecycle.resume('devin-chat');
  assert.ok(resumed);
  const applyTurn = async (prompt: string) => {
    const live = requireLive(h, 'devin-chat');
    for await (const event of live.session.stream(prompt))
      if (event.tokens) context.recordUsage('devin-chat', 'devin-chat', event.tokens);
    return [live.summary.tokensIn, live.summary.tokensOut];
  };
  assert.deepEqual(await applyTurn('hello'), [100, 40]);
  await writeFile(
    join(cwd, 'usage.json'),
    JSON.stringify([
      {
        sessionUpdate: 'usage_update',
        used: 13,
        size: 100,
        _meta: {
          'cognition.ai/inputTokens': 10,
          'cognition.ai/outputTokens': 3,
        },
      },
    ]),
  );
  assert.deepEqual(await applyTurn('usage'), [110, 43]);
  assert.equal(await h.lifecycle.resume('devin-chat'), resumed);
  assert.deepEqual(await applyTurn('hello'), [110, 43]);
  historical[0] = { ...resumed.summary };
  await h.lifecycle.close('devin-chat');
  assert.ok(await h.lifecycle.resume('devin-chat'));
  assert.deepEqual(await applyTurn('hello'), [110, 43]);
  assert.deepEqual(await applyTurn('usage'), [120, 46]);
});

test('Droid resume reapplies edits-only while keeping the stored or native autonomy', async () => {
  const indexed = createHarness([
    summary('app-permissions', 'provider-permissions', { autonomy: 'low' }),
  ]);
  const stored = queueLoad(indexed, 'provider-permissions');
  await indexed.lifecycle.resume('app-permissions');
  assert.deepEqual(stored.settings[0], { autonomyLevel: 'off' });
  assert.equal(indexed.registry.getLive('app-permissions')?.summary.autonomy, 'low');

  const unindexed = createHarness();
  const external = new FakeFactorySession('external-session', {}, unindexed.calls, {
    settings: { autonomyLevel: 'low' },
  });
  queueLoad(unindexed, 'external-session', external);
  await unindexed.lifecycle.resume('external-session');
  assert.deepEqual(external.settings[0], { autonomyLevel: 'off' });
  assert.equal(unindexed.registry.getLive('external-session')?.summary.autonomy, 'low');
});

test('agent completion cannot start a turn while Stop or Send now is outstanding', async () => {
  const h = createHarness([summary('app-1', 'provider-1')]);
  const provider = queueLoad(h, 'provider-1');
  await h.lifecycle.resume('app-1');
  const live = requireLive(h, 'app-1');
  for (const flag of ['interrupting', 'interruptingToSend'] as const) {
    if (flag === 'interrupting') live.turn.requestStop();
    else live.turn.requestSendNow();
    assert.equal(
      h.lifecycle.wakeForSettledAgents('app-1', 'agent result', 'Agents finished'),
      false,
    );
    assert.deepEqual(provider.prompts, []);
    if (flag === 'interrupting') live.turn.clearStop();
    else live.turn.refuseSendNow();
  }
  assert.equal(h.lifecycle.wakeForSettledAgents('app-1', 'agent result', 'Agents finished'), true);
  await live.turn.turnPromise;
  assert.deepEqual(provider.prompts, ['agent result']);
  // A wave held back by a Stop is owed once the Stop is over: the lifecycle
  // asks the child sessions to try again as soon as the flag clears.
  const retriesBefore = retryWaveCount(h);
  await h.lifecycle.interrupt('app-1');
  assert.equal(live.turn.interrupting, false);
  assert.equal(retryWaveCount(h), retriesBefore + 1);
  await h.lifecycle.close('app-1');
});

function retryWaveCount(harness: Harness): number {
  return harness.calls.filter(
    (call) => call.target === 'cleanup' && call.method === 'children.retryWave',
  ).length;
}

test('agent wake setup failures reach the background-turn error owner', async () => {
  const h = createHarness([summary('app-1', 'provider-1')]);
  queueLoad(h, 'provider-1');
  await h.lifecycle.resume('app-1');
  h.history.nextSyncError = new Error('wake persistence failed');
  h.lifecycle.wakeForSettledAgents('app-1', 'agent result', 'Agents finished');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    h.events.filter((event) => event.type === 'error').map((event) => event.message),
    ['wake persistence failed'],
  );
  await h.lifecycle.close('app-1');
});

test('a Stop takes back a prompt that has not started its turn', async () => {
  const h = createHarness([summary('app-1', 'provider-1')]);
  const provider = new FakeFactorySession('provider-1', {}, h.calls);
  queueLoad(h, 'provider-1', provider);
  await h.lifecycle.resume('app-1');
  requireLive(h, 'app-1').summary.provider = 'claude';
  let settle: () => void = () => undefined;
  h.setSettingsWait(
    () =>
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
  );

  const sending = h.lifecycle.send('app-1', 'stopped while it waited');
  await new Promise((resolve) => setImmediate(resolve));
  await h.lifecycle.interrupt('app-1');
  settle();
  await sending;

  assert.deepEqual(provider.prompts, []);
  await h.lifecycle.close('app-1');
});

// A provider whose resume hands back a Droid fake, optionally after the
// caller's hook (an assertion or a gate) has run.
function harnessResumeProvider(
  harness: Harness,
  session: FakeFactorySession,
  kind: ProviderKind,
  beforeResume: (id: string, input: ProviderResumeInput) => Promise<void> | void = () => undefined,
  setInteractionMode?: (mode: string) => Promise<void>,
): Provider {
  const resumed = new DroidProviderSession(session.sessionId, session, harness.runtime);
  return {
    kind,
    create: () => Promise.reject(new Error('unexpected create')),
    fork: () => Promise.reject(new Error('unexpected fork')),
    readUsage: () => Promise.reject(new Error('unexpected usage read')),
    resume: async (id, input) => {
      await beforeResume(id, input);
      return {
        provider: kind,
        get autonomy() {
          return resumed.autonomy;
        },
        providerSessionId: id,
        ...(setInteractionMode ? { setInteractionMode } : {}),
        stream: resumed.stream.bind(resumed),
        steer: () => Promise.resolve(false),
        setModel: resumed.setModel.bind(resumed),
        setAutonomy: resumed.setAutonomy.bind(resumed),
        interrupt: resumed.interrupt.bind(resumed),
        close: resumed.close.bind(resumed),
      };
    },
  };
}

test('a context switch waits for the turn and resumes the same chat before queued work', async () => {
  const stored: SessionSummary[] = [];
  const userMessages: string[] = [];
  const h = createHarness(stored, undefined, { onUserPrompt: (id) => userMessages.push(id) });
  const original = queueCreate(h, 'context-switch');
  const gate = original.deferNextStream();
  await h.lifecycle.create(createCommand());
  await original.waitForPrompts(1);
  const live = requireLive(h, 'context-switch');
  live.summary.provider = 'claude';
  live.summary.interactionMode = 'spec';
  live.summary.contextWindowTokens = 1000000;
  live.summary.maxContextTokens = 1000000;
  const replacement = new FakeFactorySession('context-switch', {}, h.calls);
  h.setProvider(
    harnessResumeProvider(
      h,
      replacement,
      'claude',
      (id, input) => {
        assert.equal(id, 'context-switch');
        assert.equal(input.contextWindowTokens, 200000);
      },
      async (mode) => {
        assert.equal(mode, 'spec');
      },
    ),
  );
  const settings = new SessionModelSettings({
    registry: h.registry,
    runtime: h.runtime,
    getFactoryDefaults: async () => ({}),
    providerDefaultModelId: () => 'model-default',
    knownModel: () => undefined,
    validateModelSettings: async (_summary, selection) => {
      if (selection.modelId === 'unavailable') throw new Error('1M context unavailable');
    },
    maxContextTokensForModel: () => undefined,
    isShutdownStarted: () => false,
    refreshPrimary: async () => undefined,
    onPrimaryModelChanged: () => Promise.resolve(),
    onSettled: () => {
      stored.splice(0, stored.length, { ...live.summary });
    },
    emitError: (error) => assert.fail(error.message),
  });
  h.setSettingsWait(() => settings.waitForMutations('context-switch'));
  const changed = settings.update('context-switch', 'primary', { contextWindowTokens: 200000 });
  await h.lifecycle.send('context-switch', 'next');
  assert.equal(live.summary.contextWindowTokens, 1000000);
  assert.equal(live.turn.closeMode, undefined);
  gate.resolve();
  assert.equal(await changed, true);
  await replacement.waitForPrompts(1);
  assert.equal(requireLive(h, 'context-switch').summary.appSessionId, 'context-switch');
  assert.equal(requireLive(h, 'context-switch').summary.contextWindowTokens, 200000);
  assert.deepEqual(original.prompts, ['first']);
  assert.deepEqual(replacement.prompts, ['next']);
  assert.ok(h.calls.some((call) => call.method === 'close' || call.method === 'session.close'));
  await requireLive(h, 'context-switch').turn.turnPromise;
  const beforeRejected = h.registry.getCanonicalSummary('context-switch');
  await assert.rejects(
    settings.update('context-switch', 'primary', {
      modelId: 'unavailable',
      contextWindowTokens: 1000000,
    }),
    /1M context unavailable/,
  );
  assert.deepEqual(h.registry.getCanonicalSummary('context-switch'), beforeRejected);
  assert.equal(requireLive(h, 'context-switch').restartBeforeNextTurn, undefined);

  // A Stop that lands while the chat is relaunching has no runtime to
  // interrupt, and still keeps the prompt from being sent.
  assert.equal(
    await settings.update('context-switch', 'primary', { contextWindowTokens: 1000000 }),
    true,
  );
  let finishResume: () => void = () => undefined;
  const resuming = new Promise<void>((resolve) => {
    finishResume = resolve;
  });
  const relaunched = new FakeFactorySession('context-switch', {}, h.calls);
  h.setProvider(harnessResumeProvider(h, relaunched, 'claude', () => resuming));
  const sending = h.lifecycle.send('context-switch', 'stopped before it was sent');
  while (h.registry.getLive('context-switch'))
    await new Promise((resolve) => setImmediate(resolve));
  await h.lifecycle.interrupt('context-switch');
  userMessages.length = 0;
  // Sent after the Stop, while the chat still has no runtime: these wait for
  // it in the order they were sent.
  const later = [
    h.lifecycle.send('context-switch', 'second'),
    h.lifecycle.send('context-switch', 'third'),
  ];
  finishResume();
  await Promise.all([sending, ...later]);
  await relaunched.waitForPrompts(2);
  assert.deepEqual(relaunched.prompts, ['second', 'third']);
  assert.deepEqual(userMessages, ['context-switch', 'context-switch']);
  await requireLive(h, 'context-switch').turn.turnPromise;

  // A send still being prepared when the relaunch begins joins its queue.
  const window = requireLive(h, 'context-switch').summary.contextWindowTokens;
  assert.equal(
    await settings.update('context-switch', 'primary', {
      contextWindowTokens: window === 200000 ? 1000000 : 200000,
    }),
    true,
  );
  assert.equal(requireLive(h, 'context-switch').restartBeforeNextTurn, true);
  let finishSecondResume: () => void = () => undefined;
  const resumingAgain = new Promise<void>((resolve) => {
    finishSecondResume = resolve;
  });
  const again = new FakeFactorySession('context-switch', {}, h.calls);
  h.setProvider(harnessResumeProvider(h, again, 'claude', () => resumingAgain));
  let prepareSecond: () => void = () => undefined;
  let applies = 0;
  h.setPendingApply(async () => {
    applies += 1;
    if (applies === 2)
      await new Promise<void>((resolve) => {
        prepareSecond = resolve;
      });
    return true;
  });
  const first = h.lifecycle.send('context-switch', 'A');
  const second = h.lifecycle.send('context-switch', 'B');
  // B finishes preparing while A's relaunch has the chat without a runtime.
  while (h.registry.getLive('context-switch'))
    await new Promise((resolve) => setImmediate(resolve));
  prepareSecond();
  await new Promise((resolve) => setImmediate(resolve));
  finishSecondResume();
  await Promise.all([first, second]);
  // Bounded, so a dropped B fails the assertion instead of hanging the suite.
  for (let tick = 0; tick < 500 && again.prompts.length < 2; tick += 1)
    await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(again.prompts, ['A', 'B']);
  await h.lifecycle.close('context-switch');
});

test('dependent ownership is committed before the first provider turn, and a failed commit runs nothing', async () => {
  let release = () => {};
  let entered = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const binding = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const h = createHarness([], async (session, clientRef) => {
    assert.equal(session.appSessionId, 'bound');
    assert.equal(clientRef, 'client-1');
    entered();
    await gate;
  });
  const provider = queueCreate(h, 'bound');
  const creating = h.lifecycle.create(createCommand());
  await binding;
  assert.equal(
    h.calls.some((call) => call.method === 'stream'),
    false,
  );
  release();
  await creating;
  await provider.waitForPrompts(1);
  await h.lifecycle.closeAll();

  const failed = createHarness([], async () => {
    throw new Error('Project ledger is full');
  });
  queueCreate(failed, 'failed-bind');
  await failed.lifecycle.create(createCommand());
  assert.equal(
    failed.calls.some((call) => call.method === 'stream'),
    false,
  );
  assert.equal(failed.registry.getLive('failed-bind'), undefined);
  assert.ok(
    failed.events.some(
      (event) => event.type === 'error' && event.message.includes('Project ledger is full'),
    ),
  );
});

test('an ordinary chat can create its first canvas during its initial turn', async (t) => {
  const h = createHarness();
  const workspace = await CanvasWorkspace.open(await canvasRoot(t), quietBuilds(), {
    isChatKnown: () => true,
    isScopeActive: (scopeId) => h.canvasScopes.isScopeActive(scopeId),
    bindScopeCanvas: (scopeId, canvasId) => {
      h.canvasScopes.bindScopeCanvas(scopeId, canvasId);
    },
  });
  t.after(() => workspace.close());
  const provider = queueCreate(h, 'ordinary');
  const gate = provider.deferNextStream();

  await h.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  const scope = turnLease(h, 'ordinary');
  assert.equal(scope.canvasId, null);
  assert.deepEqual(scope.context.designSystem, AUTO_DESIGN_SYSTEM_REF);

  const created = await workspace.create(scope, {
    mutationId: 'ordinary-create',
    frames: [{ name: 'Ordinary', width: 720, height: 720, designSystem: AUTO_DESIGN_SYSTEM_REF }],
  });
  assert.equal(workspace.attachedCanvasId('ordinary'), created.canvasId);
  assert.equal(h.canvasTurns.requireScope(scope.scopeId).canvasId, created.canvasId);
  gate.resolve();
  await requireLive(h, 'ordinary').turn.turnPromise;
  assert.throws(() => h.canvasTurns.requireScope(scope.scopeId), { code: 'scope_expired' });
});

test("a started chat's first prompt keeps its starter's guard until the provider takes it", async () => {
  let allowed = true;
  const handed: (() => boolean)[] = [];
  const h = createHarness([], undefined, {
    runPrimaryTurn: (_live, { stillAllowed }) => {
      if (stillAllowed) handed.push(stillAllowed);
      return Promise.resolve();
    },
  });
  queueCreate(h, 'started');
  await h.lifecycle.create(createCommand(), undefined, undefined, undefined, {
    startedBy: { by: 'outside', clientId: 'c1' },
    checkStarter: () => {
      if (!allowed) throw new Error('The user took the access away.');
    },
  });
  assert.equal(handed.length, 1);
  assert.equal(handed[0](), true);
  // Revoked after the chat was admitted, before the provider took the prompt.
  allowed = false;
  assert.equal(handed[0](), false);
});

test('a first prompt runs under the kit its create pinned', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'first-pinned');
  const gate = provider.deferNextStream();
  const kit = { id: 'droidex', version: 1, mode: 'dark' } as const;
  const canvasContext = { designs: [], elements: [], designSystem: kit };

  await h.lifecycle.create({ ...createCommand(), canvasContext });
  await provider.waitForPrompts(1);
  assert.deepEqual(turnLease(h, 'first-pinned').context.designSystem, kit);
  gate.resolve();
  await requireLive(h, 'first-pinned').turn.turnPromise;
});

test('a queued or reordered prompt runs under the references it was sent with', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'pinned');
  const gates = [
    provider.deferNextStream(),
    provider.deferNextStream(),
    provider.deferNextStream(),
  ];
  await h.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  // Composed against one selection, then the pane moved on before the next.
  await h.lifecycle.send('pinned', 'queued', undefined, undefined, pinned('dsg_queued'));
  await h.lifecycle.send('pinned', 'steered', undefined, 'steer-1', pinned('dsg_steered'));
  await h.lifecycle.sendNow('pinned', 'steer-1');
  // Send now stops the create's turn and revokes its lease.
  assert.equal(h.canvasTurns.activeScope('pinned'), undefined);

  gates[0].resolve();
  await provider.waitForPrompts(2);
  assert.deepEqual(turnLease(h, 'pinned').allowedDesignIds, ['dsg_steered']);

  gates[1].resolve();
  await provider.waitForPrompts(3);
  assert.deepEqual(provider.prompts, ['first', 'steered', 'queued']);
  // Reordering moved the prompts, not their references.
  assert.deepEqual(turnLease(h, 'pinned').allowedDesignIds, ['dsg_queued']);

  gates[2].resolve();
  await requireLive(h, 'pinned').turn.turnPromise;
  assert.equal(h.canvasTurns.activeScope('pinned'), undefined);
});

test('Stop and provider replacement end a turn’s Canvas authority before they await', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'authority');
  const first = provider.deferNextStream();
  const second = provider.deferNextStream();
  await h.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await h.lifecycle.send('authority', 'pinned', undefined, undefined, pinned('dsg_hey'));
  first.resolve();
  await provider.waitForPrompts(2);
  const stopped = turnLease(h, 'authority');

  // Stop: the lease is gone before the provider has been asked to unwind.
  const interruptGate = provider.deferNextInterrupt();
  const stopping = h.lifecycle.interrupt('authority');
  assert.equal(h.canvasTurns.activeScope('authority'), undefined);
  assert.throws(() => h.canvasTurns.requireScope(stopped.scopeId), { code: 'scope_expired' });
  interruptGate.resolve();
  await stopping;
  second.resolve();
  await requireLive(h, 'authority').turn.turnPromise;

  // A turn whose provider session is replaced under it: the lease ends with the
  // old provider, and the prompt redelivered to the replacement leases again.
  const third = provider.deferNextStream();
  const running = h.lifecycle.send(
    'authority',
    'running',
    undefined,
    undefined,
    pinned('dsg_running'),
  );
  await provider.waitForPrompts(3);
  const replaced = turnLease(h, 'authority');
  await h.lifecycle.send('authority', 'queued', undefined, undefined, pinned('dsg_queued'));
  const replacement = queueLoad(h, 'authority');
  const closing = h.lifecycle.close('authority', 'preserve-pending');
  assert.throws(() => h.canvasTurns.requireScope(replaced.scopeId), { code: 'invalid_input' });
  third.resolve();
  await Promise.all([closing, running]);
  await replacement.waitForPrompts(1);
  assert.deepEqual(replacement.prompts, ['queued']);
  const redelivered = turnLease(h, 'authority');
  assert.deepEqual(redelivered.allowedDesignIds, ['dsg_queued']);
  assert.equal(redelivered.generation, replaced.generation + 1);
});

test('a steer the model takes in leases its own references beside the running turn', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'steering');
  const first = provider.deferNextStream();
  const second = provider.deferNextStream();
  await h.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await h.lifecycle.send('steering', 'running', undefined, undefined, pinned('dsg_running'));
  first.resolve();
  await provider.waitForPrompts(2);
  const live = requireLive(h, 'steering');
  const turn = turnLease(h, 'steering');

  const deliveries: ((delivered: boolean) => void)[] = [];
  live.session.steer = () =>
    new Promise<boolean>((settle) => {
      deliveries.push(settle);
    });
  const steering = h.lifecycle.send(
    'steering',
    'steered',
    undefined,
    'steer-1',
    pinned('dsg_steered'),
  );
  while (deliveries.length < 1) await new Promise((resolve) => setImmediate(resolve));
  // Nothing is leased until the model has it.
  assert.equal(h.canvasTurns.activeScope('steering')?.scopeId, turn.scopeId);
  deliveries[0](true);
  await steering;

  const steer = turnLease(h, 'steering');
  assert.deepEqual(steer.allowedDesignIds, ['dsg_steered']);
  // The running turn's lease is untouched and still answers by name.
  assert.equal(h.canvasTurns.requireScope(turn.scopeId), turn);
  assert.deepEqual(turn.allowedDesignIds, ['dsg_running']);

  second.resolve();
  await live.turn.turnPromise;
  assert.equal(h.canvasTurns.activeScope('steering'), undefined);
  assert.throws(() => h.canvasTurns.requireScope(steer.scopeId), { code: 'scope_expired' });
});

test('a late steer cannot lease the next turn', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'late-steer');
  const first = provider.deferNextStream();
  const second = provider.deferNextStream();
  const third = provider.deferNextStream();
  await h.lifecycle.create(createCommand());
  await provider.waitForPrompts(1);
  await h.lifecycle.send('late-steer', 'running', undefined, undefined, pinned('dsg_running'));
  first.resolve();
  await provider.waitForPrompts(2);
  const live = requireLive(h, 'late-steer');
  let deliver: (accepted: boolean) => void = () => undefined;
  let entered = (): void => undefined;
  const delivering = new Promise<void>((resolve) => {
    entered = resolve;
  });
  live.session.steer = () => {
    entered();
    return new Promise<boolean>((resolve) => {
      deliver = resolve;
    });
  };

  const steering = h.lifecycle.send(
    'late-steer',
    'old steer',
    undefined,
    'old-steer',
    pinned('dsg_old'),
  );
  await delivering;
  await h.lifecycle.send('late-steer', 'next turn', undefined, undefined, pinned('dsg_next'));
  second.resolve();
  await provider.waitForPrompts(3);
  const next = turnLease(h, 'late-steer');
  assert.deepEqual(next.allowedDesignIds, ['dsg_next']);
  deliver(true);
  await steering;
  assert.equal(h.canvasTurns.activeScope('late-steer')?.scopeId, next.scopeId);
  third.resolve();
  await live.turn.turnPromise;
});

test('a steer pending across provider adoption cannot lease the replacement turn', async () => {
  const h = createHarness();
  const original = queueCreate(h, 'adopted-steer');
  const first = original.deferNextStream();
  await h.lifecycle.create(createCommand());
  await original.waitForPrompts(1);
  const live = requireLive(h, 'adopted-steer');
  let deliver: (accepted: boolean) => void = () => undefined;
  let entered = (): void => undefined;
  const delivering = new Promise<void>((resolve) => {
    entered = resolve;
  });
  live.session.steer = () => {
    entered();
    return new Promise<boolean>((resolve) => {
      deliver = resolve;
    });
  };
  const steering = h.lifecycle.send(
    'adopted-steer',
    'old steer',
    undefined,
    'old-steer',
    pinned('dsg_old'),
  );
  await delivering;

  // Compaction keeps LiveSession and replaces its provider after invalidating
  // the old era. The old steer must not bind through the new turn's handle.
  h.canvasTurns.endSession('adopted-steer');
  const replacement = new FakeFactorySession('replacement', {}, h.calls);
  const nextGate = replacement.deferNextStream();
  live.session = new DroidProviderSession('replacement', replacement, h.runtime);
  first.resolve();
  await live.turn.turnPromise;
  const sending = h.lifecycle.send(
    'adopted-steer',
    'new turn',
    undefined,
    undefined,
    pinned('dsg_new'),
  );
  await replacement.waitForPrompts(1);
  const next = turnLease(h, 'adopted-steer');
  deliver(true);
  await steering;
  assert.equal(h.canvasTurns.activeScope('adopted-steer')?.scopeId, next.scopeId);
  nextGate.resolve();
  await sending;
});

test('a Bot chat is recorded at the autonomy its provider holds it to, not the one asked for', async () => {
  const h = createHarness();
  queueCreate(h, 'held-off');
  // As Droid does for a Bot session: whatever is asked, it runs at Off.
  const droid = new DroidProvider(h.runtime, () => undefined);
  h.setProvider(
    Object.assign(Object.create(droid) as DroidProvider, {
      create: (input: ProviderOpenInput) => droid.create({ ...input, autonomy: 'off' }),
    }),
  );
  const command = {
    ...createCommand(),
    sessionPurpose: 'bot' as const,
    autonomy: 'medium' as const,
  };
  assert.equal(
    await h.lifecycle.createAutomatic(command, 'bot-home', {
      firstTurn: { prompt: () => 'hello', isCurrent: () => true, dispatched: () => undefined },
      botTools: botToolSet('home'),
    }),
    true,
  );
  assert.equal(h.registry.getCanonicalSummary('bot-home')?.autonomy, 'off');
  await h.lifecycle.closeAll();
});

test('a resumed Droid Bot chat keeps its tool set, which its approvals key on, and a reader runs at Off', async () => {
  for (const [role, level] of [
    ['home', 'medium'],
    ['reader', 'off'],
  ] as const) {
    const botTools = botToolSet(role);
    const h = createHarness([
      summary(`bot-${role}`, `provider-${role}`, {
        sessionPurpose: 'bot',
        botTools,
        autonomy: 'medium',
      }),
    ]);
    queueLoad(h, `provider-${role}`);
    assert.ok(await h.lifecycle.resume(`bot-${role}`));
    const live = requireLive(h, `bot-${role}`);
    assert.equal(botToolRole(live.summary.botTools), role);
    assert.equal(live.summary.autonomy, level);
    await h.lifecycle.closeAll();
  }
});

test("delegated notifications preserve a running typed turn's leases and interrupt state", async () => {
  const h = createHarness();
  const session = new FakeFactorySession('delegated', {}, h.calls);
  let notify: (running: boolean) => void = () => undefined;
  h.setProvider(
    delegatingProvider(h, session, (listener) => {
      notify = listener;
    }),
  );
  const first = session.deferNextStream();
  const second = session.deferNextStream();
  await h.lifecycle.create(createCommand());
  await session.waitForPrompts(1);
  await h.lifecycle.send('delegated', 'pinned', undefined, undefined, pinned('dsg_hey'));
  first.resolve();
  await session.waitForPrompts(2);
  const typed = turnLease(h, 'delegated');

  // Codex starts a turn of its own behind the typed one; the typed turn's lease
  // stays the chat's, and that turn settling does not revoke it.
  notify(true);
  assert.equal(h.canvasTurns.requireScope(typed.scopeId), typed);
  notify(false);
  assert.equal(h.canvasTurns.requireScope(typed.scopeId), typed);

  await h.lifecycle.interrupt('delegated');
  notify(true);
  notify(false);
  assert.equal(requireLive(h, 'delegated').turn.interrupting, true);
  assert.equal(requireLive(h, 'delegated').turn.streaming, true);

  second.resolve();
  await requireLive(h, 'delegated').turn.turnPromise;
  assert.equal(h.canvasTurns.activeScope('delegated'), undefined);
  assert.throws(() => h.canvasTurns.requireScope(typed.scopeId), { code: 'scope_expired' });
});

test('automatic creates and resumes reserve the same twenty slots while user starts remain open', async () => {
  const h = createHarness([summary('cold'), summary('other-cold')]);
  for (let index = 0; index < 18; index += 1) {
    queueCreate(h, `resident-${index}`);
    await h.lifecycle.createAutomatic(createCommand(), `thread-${index}`);
  }
  let releaseCreate: () => void = () => undefined;
  const compactionReady = new Promise<number>((resolve) => {
    releaseCreate = () => resolve(1000);
  });
  h.setCompactionLimit(() => compactionReady);
  queueCreate(h, 'new-provider');
  const opening = h.lifecycle.createAutomatic(createCommand(), 'queued-identity');
  const resumeGate = h.runtime.deferNextLoad();
  queueLoad(h, 'cold');
  const resuming = h.lifecycle.resume('cold', true);
  await h.runtime.waitForLoad('cold');
  assert.deepEqual(h.lifecycle.runtimeLoad(), { live: 20, limit: 20 });
  assert.equal(await h.lifecycle.createAutomatic(createCommand(), 'excess'), false);
  assert.deepEqual(await h.lifecycle.deliverScheduled('other-cold', 'wait', () => true), {
    status: 'busy',
    retryOn: 'capacity',
  });
  releaseCreate();
  resumeGate.resolve();
  assert.equal(await opening, true);
  assert.equal(await resuming, h.registry.getLive('cold'));
  assert.equal(
    h.registry.getCanonicalSummary('queued-identity')?.providerSessionId,
    'new-provider',
  );
  assert.deepEqual(h.lifecycle.runtimeLoad(), { live: 20, limit: 20 });
  h.setCompactionLimit(() => Promise.resolve(1000));
  queueCreate(h, 'user-chat');
  await h.lifecycle.create(createCommand());
  assert.ok(h.registry.getLive('user-chat'));
  await h.lifecycle.closeAll();
});

test('registration publishes each runtime without double-counting its create reservation', async () => {
  const h = createHarness();
  for (let index = 0; index < 20; index += 1) {
    queueCreate(h, `provider-${index}`);
    assert.equal(await h.lifecycle.createAutomatic(createCommand(''), `queued-${index}`), true);
  }
  assert.deepEqual(
    h.runtimeLoads,
    Array.from({ length: 20 }, (_, index) => index + 1),
  );
  assert.deepEqual(h.lifecycle.runtimeLoad(), { live: 20, limit: 20 });
  await h.lifecycle.closeAll();
});

test('queued identities reach real Droid, Claude and Codex mappers on creation and resume', async (t) => {
  const { cwd, executable } = await providerIdentityCli(t);
  const paths = { CLAUDE_PATH: process.env.CLAUDE_PATH, CODEX_PATH: process.env.CODEX_PATH };
  process.env.CLAUDE_PATH = executable;
  process.env.CODEX_PATH = executable;
  t.after(() => {
    for (const [key, value] of Object.entries(paths)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const kind of ['droid', 'claude', 'codex'] as const) {
    const stored: SessionSummary[] = [];
    const replies: TranscriptEvent[] = [];
    const h = createHarness(stored, undefined, {
      runPrimaryTurn: async (live, { prompt, delivery }) => {
        for await (const event of live.session.stream(prompt)) {
          delivery?.accepted();
          if (event.transcript) replies.push(event.transcript);
        }
      },
    });
    t.after(() => h.lifecycle.closeAll());
    h.setProvider(
      kind === 'droid'
        ? new DroidProvider(h.runtime, () => undefined)
        : kind === 'claude'
          ? new ClaudeProvider()
          : new CodexProvider(),
    );
    const original = queueCreate(h, 'provider-id');
    original.queueStreamEvents([assistantTextDelta('Mapped reply.')]);
    const appSessionId = `queued-${kind}`;
    await h.lifecycle.createAutomatic({ ...createCommand(''), provider: kind, cwd }, appSessionId);
    await h.lifecycle.send(appSessionId, 'First reply');
    const created = requireLive(h, appSessionId).summary;
    // Resume with a distinct backend identity even on providers that pin the requested id at creation.
    const providerSessionId =
      kind === 'droid' ? created.providerSessionId : 'different-provider-id';
    assert.ok(providerSessionId);
    stored.push({ ...created, providerSessionId });
    await h.lifecycle.close(appSessionId);
    queueLoad(h, providerSessionId).queueStreamEvents([assistantTextDelta('Mapped reply.')]);
    const receipt = await h.lifecycle.deliverScheduled(appSessionId, 'Follow-up', () => true);
    assert.equal(receipt.status, 'accepted');
    if (receipt.status === 'accepted') await receipt.settled;
    assert.equal(h.registry.getLive(appSessionId)?.summary.providerSessionId, providerSessionId);
    assert.deepEqual(
      replies
        .filter((event) => event.kind === 'text')
        .map((event) => [event.appSessionId, event.text]),
      [
        [appSessionId, 'Mapped reply.'],
        [appSessionId, 'Mapped reply.'],
      ],
    );
    assert.ok(
      h.events
        .filter((event) => event.type === 'session.created')
        .every((event) => event.session.appSessionId === appSessionId),
    );
    await h.lifecycle.closeAll();
  }
});

test('a report arriving while Stop interrupts its owner cannot start another turn', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'owner');
  const turn = provider.deferNextStream();
  await h.lifecycle.create(createCommand('working'));
  await provider.waitForPrompts(1);
  const interruption = provider.deferNextInterrupt();
  const stopping = h.lifecycle.interrupt('owner');
  const settlements: string[] = [];
  const admitted = await h.lifecycle.steerRunningTurn(
    'owner',
    'report during Stop',
    () => true,
    false,
    {
      accepted: () => settlements.push('accepted'),
      declined: (reason) => settlements.push(reason),
    },
  );
  interruption.resolve();
  await stopping;
  turn.resolve();
  await requireLive(h, 'owner').turn.turnPromise;
  assert.equal(admitted, false);
  assert.deepEqual(settlements, ['stale']);
  assert.deepEqual(provider.prompts, ['working']);
  assert.equal(requireLive(h, 'owner').turn.pendingSends.length, 0);
  await h.lifecycle.closeAll();
});

test('a report refused during a context relaunch never joins the typed prompt queue', async () => {
  const h = createHarness();
  const provider = queueCreate(h, 'owner');
  const turn = provider.deferNextStream();
  await h.lifecycle.create(createCommand('working'));
  await provider.waitForPrompts(1);
  const live = requireLive(h, 'owner');
  live.summary.provider = 'claude';
  live.restartBeforeNextTurn = true;
  await h.lifecycle.send('owner', 'typed follow-up');
  const resuming = turnGate();
  const entered = turnGate();
  const replacement = new FakeFactorySession('owner', {}, h.calls);
  h.setProvider(
    harnessResumeProvider(h, replacement, 'claude', async () => {
      entered.resolve();
      await resuming.promise;
    }),
  );
  turn.resolve();
  await entered.promise;
  const settlements: string[] = [];
  await h.lifecycle.steerRunningTurn('owner', 'thread report', () => true, false, {
    accepted: () => settlements.push('accepted'),
    declined: (reason) => settlements.push(reason),
  });
  assert.equal(live.turn.pendingSends.length, 0);
  await h.lifecycle.interrupt('owner');
  resuming.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(settlements, ['stale']);
  assert.deepEqual(replacement.prompts, []);
  await h.lifecycle.closeAll();
});

test('a Codex thread resumes only with the Project tools it was started with', async () => {
  const codex: Provider = {
    kind: 'codex',
    create: () => Promise.reject(new Error('unexpected create')),
    fork: () => Promise.reject(new Error('unexpected fork')),
    resume: () => Promise.reject(new Error('unexpected resume')),
    readUsage: () => Promise.reject(new Error('unexpected usage read')),
  };
  const cases = [
    // Its Project was archived or deleted, so the chat now opens with no role.
    {
      stored: 'lead-1',
      role: undefined,
      refusal: /holds Project tools its Project no longer gives/,
    },
    { stored: 'lead-1', role: 'lead', refusal: /holds Project tools its Project no longer gives/ },
    { stored: undefined, role: 'lead', refusal: /has no Project tools/ },
    {
      stored: 'worker-1',
      role: 'worker',
      refusal: /holds Project tools its Project no longer gives/,
    },
  ] as const;
  for (const { stored, role, refusal } of cases) {
    const h = createHarness(
      [summary('lead', 'lead', { provider: 'codex', ...(stored ? { projectTools: stored } : {}) })],
      undefined,
      {
        startLocalMcpServers: () =>
          Promise.resolve({ servers: [], configs: [], ...(role ? { projectRole: role } : {}) }),
      },
    );
    h.setProvider(codex);
    assert.equal(await h.lifecycle.resume('lead'), undefined);
    const messages = h.events.flatMap((event) => (event.type === 'error' ? [event.message] : []));
    assert.ok(
      messages.some((message) => refusal.test(message)),
      messages.join('\n'),
    );
    assert.ok(!messages.some((message) => /unexpected resume/.test(message)));
  }
});

test('marking chats for restart keeps them behind until voice opens the replacement', async () => {
  const h = createHarness([summary('voice', 'provider')], undefined, {
    stopVoiceSession: (id) => relay.closeSession(id),
  });
  const relay = new SessionVoice({
    liveSession: (id) => h.registry.getLive(id)?.session,
    ensureRunning: async (id) => {
      const session = (await h.lifecycle.prepareTurn(id))?.session;
      let live = false;
      return (
        session &&
        Object.assign(session, {
          voice: {
            isLive: () => live,
            listVoices: async () => ({ voices: [] }),
            onEvent: () => () => undefined,
            start: async () => void (live = true),
            stop: async () => void (live = false),
          },
        })
      );
    },
    emit: (event) => h.events.push(event),
    appendTranscript: () => undefined,
    liveChanged: () => undefined,
    userSpoke: () => undefined,
  });
  const start = (attempt: string) =>
    relay.handle({ type: 'voice.start', appSessionId: 'voice', sdp: 'offer', attempt });
  const closes = () =>
    h.events.filter((event) => event.type === 'voice.state' && event.status === 'closed').length;
  queueLoad(h, 'provider');
  await start('first');
  const original = requireLive(h, 'voice');
  const target = { owner: 'droidex', harness: 'droid', name: 'droidex-library' } as const;
  await mcpSwitches.set([target], false);
  try {
    const chats = openChats(
      () => h.registry.liveSessionsSnapshot(),
      () => assert.fail('listed servers'),
    );
    assert.equal(chats.behind().chatsBehind, 1);
    chats.restartBehind();
    assert.deepEqual(chats.behind(), { chatsBehind: 1, chatsPendingRestart: 1 });
    queueLoad(h, 'provider');
    await start('second');
    assert.notEqual(requireLive(h, 'voice').session, original.session);
    assert.equal(relay.isLive('voice'), true);
    assert.equal(chats.behind().chatsBehind, 0);
    // The renderer answers a close by hanging up whichever attempt it holds.
    assert.equal(closes(), 0);
    await h.lifecycle.close('voice');
    assert.equal(closes(), 1);
  } finally {
    await mcpSwitches.set([target], true);
    await h.lifecycle.closeAll();
  }
});
