import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolConfirmationOutcome } from '@factory/droid-sdk/node';
import { DroidRuntime, type FactorySession } from './DroidRuntime.js';
import { DroidProviderSession } from './providers/droid/DroidProviderSession.js';
import { AgentProcessMonitor } from './processes/AgentProcessMonitor.js';
import type { ProcessRecord } from './processes/processTree.js';
import { ChildProviderCleanup } from './childProviderCleanup.js';
import { ChildSessions } from './ChildSessions.js';
import { subscribeDroidBackgroundProcesses } from './providers/droid/droidBackgroundProcesses.js';
import type { ChildParentLease, ParentChildSessions } from './ChildSessionState.js';
import type { PersistedChildSession } from './history.js';

function writeFakeDroid(dir: string, scriptBody: string): string {
  const fakeDroid = join(dir, 'fake-droid.mjs');
  writeFileSync(fakeDroid, `#!${process.execPath}\n${scriptBody}`);
  chmodSync(fakeDroid, 0o755);
  return fakeDroid;
}

function createTestMonitor(
  getTable: () => ProcessRecord[],
  options: {
    now?: () => number;
    onKill?: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void;
  } = {},
) {
  const killed: { pid: number; signal: 'SIGTERM' | 'SIGKILL' }[] = [];
  const emitted: { appSessionId: string; pids: number[] }[] = [];
  const monitor = new AgentProcessMonitor({
    listProcesses: () => Promise.resolve(getTable()),
    listWorkingDirectories: () => Promise.resolve(new Map()),
    listListeningPorts: () => Promise.resolve(new Map()),
    kill: (pid, signal) => {
      killed.push({ pid, signal });
      options.onKill?.(pid, signal);
    },
    emit: (appSessionId, processes) => {
      emitted.push({ appSessionId, pids: processes.map((p) => p.pid) });
    },
    schedule: () => ({ cancel: () => undefined }),
    scheduleKillPoll: (cb) => {
      queueMicrotask(cb);
      return { cancel: () => undefined };
    },
    now: options.now ?? (() => 120_000),
  });
  return { monitor, killed, emitted };
}

test('Droid background process roots terminate via daemon kill_background_process so same-command PID reuse never receives raw signals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-pid-reuse-'));
  const killLogFile = join(dir, 'kills.log');
  const fakeDroid = writeFakeDroid(
    dir,
    `
import { appendFileSync } from 'node:fs';
const write = (v) => process.send(JSON.stringify(v));
const liveIds = new Set(['bg-live']);
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    const isReuse = req.params.sessionId === 'pid-reuse-sess';
    reply({
      sessionId: req.params.sessionId,
      session: { messages: [] },
      settings: { modelId: 'm', reasoningEffort: 'medium' },
      backgroundProcesses: {
        capturedAtMs: 100_000,
        processes: [
          isReuse
            ? { id: 'bg-exited', pid: 41001, command: 'npm run dev', startedAtMs: 100_000 }
            : { id: 'bg-live', pid: 41002, command: 'npm run dev --café', startedAtMs: 100_000 },
        ],
      },
    });
    return;
  }
  if (req.method === 'daemon.kill_background_process') {
    const { sessionId, processId } = req.params;
    const killed = liveIds.delete(processId);
    appendFileSync(${JSON.stringify(killLogFile)}, JSON.stringify({ sessionId, processId, killed }) + '\\n');
    reply({ killed });
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    // Case 1: PID 41001 exited and was reused 900ms later by a replacement running the SAME command.
    const reuseSession = await runtime.loadSession('pid-reuse-sess');
    const reuseProvider = new DroidProviderSession('app-reuse', reuseSession, runtime, 'off');
    const reused = createTestMonitor(() => [
      { pid: 41001, ppid: 1, startedAt: 100_900, command: 'npm run dev' },
    ]);
    const stopA = reuseProvider.onProcessRootsChanged((roots) => {
      for (const root of roots) {
        reused.monitor.track('app-reuse', root.pid, () => root.isAlive(), {
          kind: 'work',
          displayCommand: root.displayCommand,
          startedAt: root.startedAt,
          terminate: root.terminate,
        });
      }
    });
    await reused.monitor.scan();
    assert.deepEqual(reused.monitor.snapshotPids(), []);
    const staleManagedId = reused.monitor.processesFor('app-reuse')[0]?.managedId;
    assert.ok(staleManagedId);
    assert.equal(await reused.monitor.stop('app-reuse', 41001, staleManagedId), false);
    assert.deepEqual(reused.killed, []);
    await assert.rejects(reused.monitor.killSession('app-reuse'), /did not terminate/);
    assert.deepEqual(reused.killed, []);
    stopA();
    await reuseProvider.close();

    // Case 2: Live process rewrites its argv (e.g. npm -> npm) and carries Unicode args; stays tracked and terminates via daemon RPC.
    const liveSession = await runtime.loadSession('pid-live-sess');
    const liveProvider = new DroidProviderSession('app-match', liveSession, runtime, 'off');
    const matched = createTestMonitor(() => [
      { pid: 41002, ppid: 1, startedAt: 100_000, command: 'npm' },
    ]);
    const stopB = liveProvider.onProcessRootsChanged((roots) => {
      for (const root of roots) {
        matched.monitor.track('app-match', root.pid, () => root.isAlive(), {
          kind: 'work',
          displayCommand: root.displayCommand,
          startedAt: root.startedAt,
          terminate: root.terminate,
        });
      }
    });
    await matched.monitor.scan();
    assert.equal(await matched.monitor.hasOwnedProcesses('app-match'), true);
    assert.equal(matched.monitor.processesFor('app-match')[0]?.pid, 41002);
    assert.equal(matched.monitor.processesFor('app-match')[0]?.command, 'npm run dev --café');
    await matched.monitor.killSession('app-match');
    assert.deepEqual(matched.killed, []);
    stopB();
    await liveProvider.close();

    const daemonKills = readFileSync(killLogFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { sessionId: string; processId: string; killed: boolean });
    assert.deepEqual(daemonKills, [
      { sessionId: 'pid-reuse-sess', processId: 'bg-exited', killed: false },
      { sessionId: 'pid-reuse-sess', processId: 'bg-exited', killed: false },
      { sessionId: 'pid-live-sess', processId: 'bg-live', killed: true },
    ]);
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reopening a session never interleaves load_session between close_session start and end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-reopen-race-'));
  const logFile = join(dir, 'ipc.log');
  const fakeDroid = writeFakeDroid(
    dir,
    `
import { appendFileSync } from 'node:fs';
const log = (line) => appendFileSync(${JSON.stringify(logFile)}, line + '\\n');
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    log('load');
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  if (req.method === 'daemon.close_session') {
    log('close:start');
    setTimeout(() => {
      log('close:end');
      reply({});
    }, 35);
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    // Trial 1: loadSession starts while handle A is open, then handle A immediately closes.
    const handleA = await runtime.loadSession('race-sess');
    const reopenA = runtime.loadSession('race-sess');
    const closeA = handleA.close();
    const [handleB] = await Promise.all([reopenA, closeA]);

    // Trial 2: handle B starts closing, then loadSession immediately reopens.
    const closeB = handleB.close();
    const reopenB = runtime.loadSession('race-sess');
    const [handleC] = await Promise.all([reopenB, closeB]);
    await handleC.close();

    const events = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
    let inClose = false;
    for (const ev of events) {
      if (ev === 'close:start') inClose = true;
      else if (ev === 'close:end') inClose = false;
      else if (ev === 'load') {
        assert.equal(
          inClose,
          false,
          `load_session must not interleave inside close: ${events.join(' -> ')}`,
        );
      }
    }
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('retrying a failed close on the same handle sends another close_session RPC until it succeeds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-retry-close-'));
  const attemptsFile = join(dir, 'attempts.txt');
  const fakeDroid = writeFakeDroid(
    dir,
    `
import { writeFileSync } from 'node:fs';
let closeAttempts = 0;
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  if (req.method === 'daemon.close_session') {
    closeAttempts += 1;
    writeFileSync(${JSON.stringify(attemptsFile)}, String(closeAttempts));
    if (closeAttempts === 1) {
      write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32000, message: 'Worker busy' } });
    } else {
      reply({});
    }
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const session = await runtime.loadSession('retry-sess');
    await assert.rejects(session.close(), /Worker busy/);
    assert.equal(Number(readFileSync(attemptsFile, 'utf8')), 1);

    // Second close() on the same handle must retry the remote close RPC.
    await session.close();
    assert.equal(Number(readFileSync(attemptsFile, 'utf8')), 2);

    // Third close() is idempotent once closed.
    await session.close();
    assert.equal(Number(readFileSync(attemptsFile, 'utf8')), 2);
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('session_closed and session_inactivity settle active streams and fire onProcessExit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-term-notices-'));
  const fakeDroid = writeFakeDroid(
    dir,
    `
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  const notify = (sessionId, notification) => write({
    jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
    method: 'daemon.session_notification', params: { sessionId, notification },
  });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.initialize_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  if (req.method === 'daemon.add_user_message') {
    const { sessionId, text } = req.params;
    reply({});
    if (text === 'trigger-closed') {
      notify(sessionId, { type: 'session_closed', timestamp: Date.now() });
    } else if (text === 'trigger-inactivity') {
      notify(sessionId, { type: 'session_inactivity', message: 'Session timed out after 300s', timestamp: Date.now(), timeoutSeconds: 300 });
    }
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const closedSession = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
    const closedExit = new Promise<Error>((resolve) =>
      runtime.onProcessExit(closedSession, resolve),
    );
    await assert.rejects(async () => {
      for await (const ev of runtime.streamTurn(closedSession, 'trigger-closed', {
        includePartialMessages: true,
      })) {
        void ev;
      }
    }, /Droid session closed/);
    assert.match((await closedExit).message, /Droid session closed/);
    assert.equal(runtime.isProcessAlive(closedSession), false);

    const idleSession = await runtime.createSession({ cwd: dir, interactionMode: 'auto' });
    const idleExit = new Promise<Error>((resolve) => runtime.onProcessExit(idleSession, resolve));
    await assert.rejects(async () => {
      for await (const ev of runtime.streamTurn(idleSession, 'trigger-inactivity', {
        includePartialMessages: true,
      })) {
        void ev;
      }
    }, /Session timed out after 300s/);
    assert.match((await idleExit).message, /Session timed out after 300s/);
    assert.equal(runtime.isProcessAlive(idleSession), false);
    // A direct follow-up stream on an exited handle must reject immediately instead of hanging.
    await assert.rejects(async () => {
      for await (const ev of idleSession.stream('follow-up-after-idle', {
        includePartialMessages: true,
      })) {
        void ev;
      }
    }, /Session timed out after 300s/);
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('child background processes stay tracked under parent across close retries and untrack once closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-child-bg-'));
  const fakeDroid = writeFakeDroid(
    dir,
    `
let closeAttempts = 0;
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    reply({
      sessionId: req.params.sessionId,
      session: { messages: [] },
      settings: { modelId: 'm', reasoningEffort: 'medium' },
      backgroundProcesses: {
        capturedAtMs: 100_000,
        processes: [{ id: 'w-1', pid: 52001, command: 'vitest --watch', startedAtMs: 100_000 }],
      },
    });
    return;
  }
  if (req.method === 'daemon.close_session') {
    closeAttempts += 1;
    if (closeAttempts === 1) {
      write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32000, message: 'Worker busy' } });
    } else {
      reply({});
    }
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const childSession: FactorySession = await runtime.loadSession('child-worker-1');
    assert.equal(runtime.processIdOf(), undefined);

    const { monitor } = createTestMonitor(() => [
      { pid: 52001, ppid: 1, startedAt: 100_100, command: 'vitest --watch' },
    ]);
    const trackedPids = new Set<number>();
    const stopRoots = subscribeDroidBackgroundProcesses(childSession, (roots) => {
      for (const root of roots) {
        trackedPids.add(root.pid);
        monitor.track('parent-app', root.pid, () => root.isAlive(), {
          kind: 'work',
          displayCommand: root.displayCommand,
          startedAt: root.startedAt,
          terminate: root.terminate,
        });
      }
    });
    const releaseProcesses = () => {
      stopRoots();
      for (const pid of trackedPids) monitor.untrack(pid, 'parent-app');
      trackedPids.clear();
    };

    assert.equal(await monitor.hasOwnedProcesses('parent-app'), true);

    const parent = {
      parentAppSessionId: 'parent-app',
      closing: false,
      lease: { turn: { closeMode: undefined } },
    } as unknown as ParentChildSessions;
    const cleanup = new ChildProviderCleanup(
      { runtime, agentProcesses: monitor, now: () => 120_000 },
      () => undefined,
    );

    // First close fails with Worker busy: cleanup keeps pending record and tracked process.
    await cleanup.release(parent, childSession, Promise.resolve(), releaseProcesses);
    assert.equal(cleanup.count('parent-app'), 1);
    assert.equal(await monitor.hasOwnedProcesses('parent-app'), true);

    // Retry succeeds: remote close runs a second time, pending record drops, and process untracks.
    await cleanup.closeParent(parent);
    assert.equal(cleanup.count('parent-app'), 0);
    assert.equal(await monitor.hasOwnedProcesses('parent-app'), false);
    await cleanup.shutdown();
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Design prompt backfill preserves restricted settings-file permissions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-settings-mode-'));
  const home = join(dir, 'home');
  const sessionsDir = join(home, '.factory', 'sessions', 'proj');
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(join(sessionsDir, 'mode-sess.jsonl'), '{"type":"session_start"}\n');
  const settingsPath = join(sessionsDir, 'mode-sess.settings.json');
  writeFileSync(settingsPath, JSON.stringify({ model: 'm' }), { mode: 0o600 });
  chmodSync(settingsPath, 0o600);

  const fakeDroid = writeFakeDroid(
    dir,
    `
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  reply({});
});
`,
  );

  const previousHome = process.env.HOME;
  const previousDroidPath = process.env.DROID_PATH;
  process.env.HOME = home;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const session = await runtime.loadSession('mode-sess', {
      permissionHandler: () => Promise.resolve(ToolConfirmationOutcome.ProceedOnce),
      systemPromptAppend: 'Design mode.',
    });
    assert.equal(lstatSync(settingsPath).mode & 0o777, 0o600);
    await session.close();
  } finally {
    await runtime.shutdown();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resume preserves newer background_processes_changed notifications emitted before loadSession resolves', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-resume-bg-race-'));
  const fakeDroid = writeFakeDroid(
    dir,
    `
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  const notify = (sessionId, notification) => write({
    jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
    method: 'daemon.session_notification', params: { sessionId, notification },
  });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    // Emit a newer live background process snapshot BEFORE the older load response arrives.
    notify(req.params.sessionId, {
      type: 'background_processes_changed',
      capturedAtMs: 200_000,
      processes: [{ id: 'bg-live', pid: 63001, command: 'npm run dev', startedAtMs: 199_900 }],
    });
    setTimeout(() => {
      reply({
        sessionId: req.params.sessionId,
        session: { messages: [] },
        settings: { modelId: 'm', reasoningEffort: 'medium' },
        backgroundProcesses: { capturedAtMs: 100_000, processes: [] },
      });
    }, 15);
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    // Top-level session tracker
    const topSession = await runtime.loadSession('resume-bg-top');
    const provider = new DroidProviderSession('app-top', topSession, runtime, 'off');
    let topPids: number[] = [];
    const stopTop = provider.onProcessRootsChanged((roots) => {
      topPids = roots.map((r) => r.pid);
    });
    assert.deepEqual(topPids, [63001]);
    stopTop();
    await provider.close();

    // Child session tracker
    const childSession = await runtime.loadSession('resume-bg-child');
    let childPids: number[] = [];
    const stopChild = subscribeDroidBackgroundProcesses(childSession, (roots) => {
      childPids = roots.map((r) => r.pid);
    });
    assert.deepEqual(childPids, [63001]);
    stopChild();
    await childSession.close();
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ChildSessions reopens an inactive child on follow-up send instead of hanging', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'droid-child-inactive-reopen-'));
  const fakeDroid = writeFakeDroid(
    dir,
    `
let loadCount = 0;
const write = (v) => process.send(JSON.stringify(v));
process.send({ type: 'factory.daemon.ready' });
process.on('message', (raw) => {
  if (typeof raw !== 'string') return;
  const req = JSON.parse(raw);
  const reply = (result) => write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, result });
  const notify = (sessionId, notification) => write({
    jsonrpc: '2.0', factoryApiVersion: '1.0.0', type: 'notification',
    method: 'daemon.session_notification', params: { sessionId, notification },
  });
  if (req.method === 'daemon.authenticate') { reply({ userId: 'u', orgId: 'o' }); return; }
  if (req.method === 'daemon.load_session_page') {
    write({ jsonrpc: req.jsonrpc, factoryApiVersion: req.factoryApiVersion, type: 'response', id: req.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (req.method === 'daemon.list_terminals') { reply({ terminals: [] }); return; }
  if (req.method === 'daemon.load_session') {
    reply({ sessionId: req.params.sessionId, session: { messages: [] }, settings: { modelId: 'm', reasoningEffort: 'medium' } });
    return;
  }
  if (req.method === 'daemon.add_user_message') {
    const { sessionId, text, messageId } = req.params;
    reply({});
    if (text === 'go-inactive') {
      notify(sessionId, { type: 'session_inactivity', message: 'Child timed out after 300s', timestamp: Date.now(), timeoutSeconds: 300 });
      return;
    }
    notify(sessionId, { type: 'assistant_text_delta', messageId: 'm-' + messageId, blockIndex: 0, textDelta: 'replied:' + text });
    notify(sessionId, {
      type: 'agent_turn_completed', turnId: messageId, reason: 'completed', durationMs: 1, turnAssistantMessageCount: 1,
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 },
    });
    if (text === 'go-inactive-after-turn') {
      setTimeout(() => notify(sessionId, { type: 'session_inactivity', message: 'Child timed out while idle', timestamp: Date.now(), timeoutSeconds: 300 }), 80);
    }
    return;
  }
  reply({});
});
`,
  );

  const previousDroidPath = process.env.DROID_PATH;
  process.env.DROID_PATH = fakeDroid;
  const runtime = new DroidRuntime('test-api-key');
  try {
    const parentId = 'parent-app';
    const childId = 'worker-1';
    const providerId = 'child-inactive-provider';
    const persisted: PersistedChildSession = {
      parentAppSessionId: parentId,
      childSessionId: childId,
      providerSessionId: providerId,
      role: 'worker',
      status: 'paused',
      modelId: 'm',
      reasoningEffort: 'medium',
      transcriptAvailable: true,
      updatedAt: 1,
    };
    const parentLease: ChildParentLease = {
      summary: {
        appSessionId: parentId,
        providerSessionId: 'parent-provider',
        provider: 'droid',
        sessionPurpose: 'chat',
        role: 'user',
        goal: 'test',
        cwd: dir,
        workspaceKind: 'folder',
        title: 'Parent',
        createdAt: 1,
        updatedAt: 1,
        phase: 'paused',
        interactionMode: 'auto',
        autonomy: 'off',
        modelId: 'm',
        reasoningEffort: 'medium',
        features: [],
        tokensIn: 0,
        tokensOut: 0,
        contextTokens: 0,
      },
      droid: {
        initResult: { settings: { modelId: 'm', reasoningEffort: 'medium' } },
      } as FactorySession,
      mcpConfigs: [],
      turn: { closeMode: undefined },
    };
    const streamEvents: string[] = [];
    const errors: { code: string; message: string }[] = [];
    let resolveIdleRelease: (() => void) | undefined;
    let watchIdleRelease = false;
    const idleReleased = new Promise<void>((resolve) => {
      resolveIdleRelease = resolve;
    });
    const noop = () => undefined;
    const noopAsync = () => Promise.resolve();
    const childSessions = new ChildSessions({
      runtime,
      agentProcesses: {
        track: noop,
        untrack: noop,
        adoptDescendantsAsRoots: () => Promise.resolve(true),
        noteActivity: noop,
      },
      registry: { getLive: (id) => (id === parentId ? parentLease : undefined) },
      history: {
        childSessions: () => [persisted],
        childSession: (_p, c) => (c === childId ? persisted : undefined),
        sessionLaunchSettings: noop,
        upsertChildSession: () => true,
      },
      timeline: {
        append: noop,
        appendPrompt: noop,
        appendStatus: noop,
        loadChildHistory: noopAsync,
        flushStreamingFor: noop,
        settleStreaming: noopAsync,
      },
      eventFlow: {
        beginTurn: noop,
        applyNotification: noop,
        applyStreamEvent: (_p, _s, _r, event) => {
          streamEvents.push(event.type);
        },
      },
      interactions: {
        interactionsFor: () => ({
          requestApproval: () => Promise.resolve('cancel'),
          requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
          isActive: () => true,
          cancelPending: noop,
        }),
      },
      compaction: {
        resolveLimit: () => Promise.resolve(128_000),
        arm: () => Promise.resolve(true),
        rearmModelChangedChild: noopAsync,
        cancel: noop,
        afterTurn: noop,
        forgetChild: noop,
        handleChildNotification: () => false,
      },
      context: { startPolling: noop, stopPolling: noop, refresh: noopAsync, forgetChild: noop },
      resolveDefaultSettings: () => ({ modelId: 'm', reasoningEffort: 'medium' }),
      onAgentWaveSettled: () => true,
      isShutdownStarted: () => false,
      emit: (event) => {
        if (event.type === 'child.error') {
          errors.push({ code: event.code, message: event.message });
        }
        if (watchIdleRelease && childSessions.counts().live === 0) {
          watchIdleRelease = false;
          resolveIdleRelease?.();
        }
      },
      nextChildSessionId: () => 'unused',
      maxOpenSessions: 8,
      maxLiveRuntimes: 4,
      maxQueuedRuntimes: 4,
      childRuntimeIdleMs: 60_000,
      now: () => Date.now(),
    });

    childSessions.attachParent(parentId);
    const identity = { parentAppSessionId: parentId, childSessionId: childId };

    // First send triggers session_inactivity mid-turn.
    await childSessions.send(identity, 'go-inactive');
    assert.ok(
      errors.some(
        (e) => e.code === 'child.send_failed' && /Child timed out after 300s/.test(e.message),
      ),
      `expected child.send_failed error, got ${JSON.stringify(errors)}`,
    );
    assert.equal(childSessions.counts().live, 0, 'inactive child runtime must be released');

    // Follow-up send reloads the child session, finishes its turn, and then goes inactive while idle.
    await childSessions.send(identity, 'go-inactive-after-turn');
    assert.equal(
      streamEvents.filter((t) => t === 'result').length,
      1,
      `expected first follow-up turn result, got events=${JSON.stringify(streamEvents)} errors=${JSON.stringify(errors)}`,
    );

    if (childSessions.counts().live !== 0) {
      watchIdleRelease = true;
      await idleReleased;
    }
    assert.equal(childSessions.counts().live, 0, 'idle inactive child runtime must be released');

    // Another follow-up send after idle inactivity reloads the child session and completes without hanging.
    await childSessions.send(identity, 'after-idle-timeout');
    assert.equal(
      streamEvents.filter((t) => t === 'result').length,
      2,
      `expected second follow-up turn result, got ${JSON.stringify(streamEvents)}`,
    );
    assert.equal(childSessions.counts().live, 1);

    await childSessions.shutdown();
  } finally {
    await runtime.shutdown();
    if (previousDroidPath === undefined) delete process.env.DROID_PATH;
    else process.env.DROID_PATH = previousDroidPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
