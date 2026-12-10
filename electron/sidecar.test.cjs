const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const http = require('node:http');
const { createSidecarSupervisor, defaultRequestHealth } = require('./sidecar.cjs');

function fakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
  };
  return child;
}

function harness(children, extras = {}) {
  const calls = [];
  const scheduled = [];
  let nowMs = 0;
  const supervisor = createSidecarSupervisor({
    entryPath: () => '/app/sidecar.mjs',
    cwd: () => '/app',
    userData: () => '/profiles/droidex',
    historyDir: extras.historyDir,
    canvasRuntimeDir: extras.canvasRuntimeDir,
    stdout: new PassThrough(),
    stderr: extras.stderr || new PassThrough(),
    now: () => nowMs,
    random: () => 0,
    requestHealth: extras.requestHealth || (async () => ({ ok: true })),
    schedule: (callback, delayMs) => {
      const item = { callback, delayMs, cancelled: false };
      scheduled.push(item);
      return () => {
        item.cancelled = true;
      };
    },
    spawnProcess: (command, args, options) => {
      calls.push({ command, args, options });
      const child = children.shift();
      assert.ok(child);
      return child;
    },
    ...('onUnexpectedExit' in extras ? { onUnexpectedExit: extras.onUnexpectedExit } : {}),
    ...('readFactoryApiKey' in extras ? { readFactoryApiKey: extras.readFactoryApiKey } : {}),
    ...('maxRestarts' in extras ? { maxRestarts: extras.maxRestarts } : {}),
    ...('restartWindowMs' in extras ? { restartWindowMs: extras.restartWindowMs } : {}),
    ...('restartBackoffMs' in extras ? { restartBackoffMs: extras.restartBackoffMs } : {}),
    ...('maxRestartBackoffMs' in extras ? { maxRestartBackoffMs: extras.maxRestartBackoffMs } : {}),
  });
  return {
    supervisor,
    calls,
    scheduled,
    advance(ms) {
      nowMs += ms;
      const due = scheduled.filter((item) => !item.cancelled && item.delayMs <= nowMs);
      for (const item of due) {
        item.cancelled = true;
        item.callback();
      }
    },
    flushScheduled() {
      const pending = scheduled.filter((item) => !item.cancelled);
      for (const item of pending) {
        item.cancelled = true;
        item.callback();
      }
    },
  };
}

test('sidecar binds an OS-assigned port and shares one concurrent startup', async () => {
  const child = fakeChild();
  const { supervisor, calls } = harness([child]);
  const first = supervisor.start();
  const second = supervisor.start();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, process.execPath);
  assert.deepEqual(calls[0].args, ['/app/sidecar.mjs']);
  assert.equal(calls[0].options.env.BRIDGE_PORT, '0');
  assert.equal(calls[0].options.env.ELECTRON_RUN_AS_NODE, '1');
  assert.match(calls[0].options.env.BRIDGE_TOKEN, /^[a-f0-9]{64}$/);
  assert.match(calls[0].options.env.CANVAS_EXPORT_TOKEN, /^[a-f0-9]{64}$/);
  assert.equal(supervisor.canvasExportToken(), calls[0].options.env.CANVAS_EXPORT_TOKEN);
  assert.notEqual(supervisor.canvasExportToken(), calls[0].options.env.BRIDGE_TOKEN);
  assert.equal(calls[0].options.env.DROIDEX_USER_DATA_DIR, '/profiles/droidex');

  child.stdout.write('SIDECAR_READY 43123\n');
  assert.deepEqual(await first, await second);
  assert.equal((await first).port, 43123);
  assert.equal(supervisor.snapshot().lifecycle, 'healthy');
});

test('history isolation uses the launcher directory and strips ambient overrides otherwise', async (t) => {
  const previous = process.env.DROIDEX_HISTORY_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.DROIDEX_HISTORY_DIR;
    else process.env.DROIDEX_HISTORY_DIR = previous;
  });
  process.env.DROIDEX_HISTORY_DIR = '/ambient/history';
  for (const historyDir of [undefined, () => '/profiles/dev/history']) {
    const child = fakeChild();
    const { supervisor, calls } = harness([child], { historyDir });
    const started = supervisor.start();
    assert.equal(calls[0].options.env.DROIDEX_HISTORY_DIR, historyDir?.());
    child.stdout.write('SIDECAR_READY 43123\n');
    await started;
  }
});

test('the Canvas runtime is passed only when the app owns one', async (t) => {
  const previous = process.env.DROIDEX_CANVAS_RUNTIME_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.DROIDEX_CANVAS_RUNTIME_DIR;
    else process.env.DROIDEX_CANVAS_RUNTIME_DIR = previous;
  });
  process.env.DROIDEX_CANVAS_RUNTIME_DIR = '/ambient/canvas-runtime';
  for (const canvasRuntimeDir of [undefined, () => '/resources/sidecar/canvas-runtime']) {
    const child = fakeChild();
    const { supervisor, calls } = harness([child], { canvasRuntimeDir });
    const started = supervisor.start();
    assert.equal(calls[0].options.env.DROIDEX_CANVAS_RUNTIME_DIR, canvasRuntimeDir?.());
    child.stdout.write('SIDECAR_READY 43123\n');
    await started;
  }
});

test('each sidecar run is answered with the current Factory API key', async () => {
  let key = 'first-key';
  const firstChild = fakeChild();
  const secondChild = fakeChild();
  const firstAnswers = [];
  const secondAnswers = [];
  firstChild.connected = true;
  secondChild.connected = true;
  firstChild.send = (message) => firstAnswers.push(message);
  secondChild.send = (message) => secondAnswers.push(message);
  const { supervisor, flushScheduled } = harness([firstChild, secondChild], {
    readFactoryApiKey: () => key,
  });

  const firstStart = supervisor.start();
  firstChild.emit('message', { type: 'factoryApiKey.request' });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(firstAnswers, [{ type: 'factoryApiKey.response', apiKey: 'first-key' }]);
  firstChild.stdout.write('SIDECAR_READY 43001\n');
  await firstStart;

  key = 'replacement-key';
  firstChild.emit('exit', 1, null);
  flushScheduled();
  secondChild.emit('message', { type: 'factoryApiKey.request' });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(secondAnswers, [{ type: 'factoryApiKey.response', apiKey: 'replacement-key' }]);
  secondChild.stdout.write('SIDECAR_READY 43002\n');
  assert.equal((await supervisor.getBridgeInfo()).port, 43002);
});

test('a secure-store read failure answers no key and does not fail startup', async () => {
  const child = fakeChild();
  const answers = [];
  const stderr = new PassThrough();
  let diagnostics = '';
  stderr.on('data', (chunk) => {
    diagnostics += String(chunk);
  });
  child.connected = true;
  child.send = (message) => answers.push(message);
  const { supervisor } = harness([child], {
    readFactoryApiKey: () => {
      throw new Error('decrypt failed');
    },
    stderr,
  });

  const started = supervisor.start();
  child.emit('message', { type: 'factoryApiKey.request' });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(answers, [{ type: 'factoryApiKey.response', apiKey: null }]);
  assert.match(diagnostics, /could not be read; continuing without it/);
  assert.doesNotMatch(diagnostics, /decrypt failed/);
  child.stdout.write('SIDECAR_READY 43001\n');
  assert.equal((await started).port, 43001);
});

test('sidecar startup rejects when the child exits before ready', async () => {
  const child = fakeChild();
  const { supervisor } = harness([child, fakeChild()]);
  const pending = supervisor.start();
  child.stderr.write('listen EADDRINUSE\n');
  child.emit('exit', 1, null);
  await assert.rejects(pending, /Sidecar exited before ready/);
});

test('stop during startup invalidates the old child before an immediate restart', async () => {
  const firstChild = fakeChild();
  const secondChild = fakeChild();
  const { supervisor, calls } = harness([firstChild, secondChild]);
  const first = supervisor.start();

  supervisor.stop();
  const second = supervisor.start();

  firstChild.stdout.write('SIDECAR_READY 43001\n');
  firstChild.emit('exit', null, 'SIGTERM');
  secondChild.stdout.write('SIDECAR_READY 43002\n');

  await assert.rejects(first, /cancelled/);
  assert.equal((await second).port, 43002);
  assert.equal((await supervisor.getBridgeInfo()).port, 43002);
  assert.equal(calls.length, 2);
});

test('stop resolves only after the sidecar process exits', async () => {
  const child = fakeChild();
  const { supervisor } = harness([child]);
  const started = supervisor.start();
  child.stdout.write('SIDECAR_READY 43001\n');
  await started;

  let stopped = false;
  const stop = supervisor.stop().then(() => {
    stopped = true;
  });
  const repeated = supervisor.stop();
  await Promise.resolve();
  assert.equal(stopped, false);
  assert.equal(supervisor.isStopping(), true);

  child.emit('exit', 0, null);
  await Promise.all([stop, repeated]);
  assert.equal(stopped, true);
  assert.equal(supervisor.isStopping(), false);
});

test('stop waits for a child killed during startup to exit', async () => {
  const child = fakeChild();
  const { supervisor } = harness([child]);
  const started = supervisor.start();
  child.stdout.write('SIDECAR_READY 0\n');
  await assert.rejects(started, /invalid port/);

  let stopped = false;
  const stop = supervisor.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  assert.equal(stopped, false);
  assert.equal(supervisor.isStopping(), true);

  child.emit('exit', null, 'SIGTERM');
  await stop;
  assert.equal(supervisor.isStopping(), false);
});

test('stopping a replacement run still waits for the run stopping before it', async () => {
  const first = fakeChild();
  const second = fakeChild();
  const { supervisor } = harness([first, second]);
  const firstStart = supervisor.start();
  first.stdout.write('SIDECAR_READY 43001\n');
  await firstStart;
  void supervisor.stop();
  const secondStart = supervisor.start();
  second.stdout.write('SIDECAR_READY 43002\n');
  await secondStart;

  let stopped = false;
  const stop = supervisor.stop().then(() => {
    stopped = true;
  });
  second.emit('exit', 0, null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, false);
  assert.equal(supervisor.isStopping(), true);

  first.emit('exit', 0, null);
  await stop;
  assert.equal(supervisor.isStopping(), false);
});

test('the working-agent count comes from /health of the run still active', async () => {
  const child = fakeChild();
  let health = async () => ({ ok: true, workingSessions: 3 });
  const { supervisor } = harness([child], { requestHealth: () => health() });
  assert.equal(await supervisor.workingSessionCount(), 0);
  const started = supervisor.start();
  await assert.rejects(supervisor.workingSessionCount(), /cannot report its work yet/);
  child.stdout.write('SIDECAR_READY 43001\n');
  await started;
  assert.equal(await supervisor.workingSessionCount(), 3);

  const answer = Promise.withResolvers();
  health = () => answer.promise;
  const counting = supervisor.workingSessionCount();
  const stopping = supervisor.stop();
  child.emit('exit', 0, null);
  await stopping;
  answer.resolve({ ok: true, workingSessions: 3 });
  await assert.rejects(counting, /stopped before reporting/);
});

test('heartbeat arms one timeout at the interval and does not stack', async () => {
  const child = fakeChild();
  const { supervisor, scheduled } = harness([child]);
  child.stdout.write('SIDECAR_READY 43001\n');
  await supervisor.start();

  const pending = scheduled.filter((item) => !item.cancelled);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.delayMs, 10_000);
  const first = pending[0];
  if (!first) throw new Error('missing heartbeat timer');
  first.cancelled = true;
  first.callback();

  const after = scheduled.filter((item) => !item.cancelled);
  assert.equal(after.length, 1);
  assert.equal(after[0]?.delayMs, 10_000);
  const stopping = supervisor.stop();
  child.emit('exit', 0, null);
  await stopping;
});

test('heartbeat backs off while hidden or low-power and stays fast while degraded', async () => {
  const child = fakeChild();
  let blocked = false;
  const { supervisor, scheduled, flushScheduled } = harness([child], {
    requestHealth: async () => {
      if (!blocked) return { ok: true };
      throw new Error('This operation was aborted');
    },
  });
  child.stdout.write('SIDECAR_READY 43001\n');
  await supervisor.start();

  const activeDelays = () =>
    scheduled.filter((item) => !item.cancelled).map((item) => item.delayMs);
  assert.deepEqual(activeDelays(), [10_000]);

  supervisor.setPowerTier('hidden');
  assert.deepEqual(activeDelays(), [30_000]);

  // Degraded overrides hidden backoff so recovery is detected promptly.
  blocked = true;
  flushScheduled();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(supervisor.snapshot().lifecycle, 'degraded');
  assert.deepEqual(activeDelays(), [2_000]);

  // Recovering while still hidden returns to the 30s hidden cadence.
  blocked = false;
  flushScheduled();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(supervisor.snapshot().lifecycle, 'healthy');
  assert.deepEqual(activeDelays(), [30_000]);

  supervisor.setPowerTier('interactive');
  assert.deepEqual(activeDelays(), [10_000]);

  const stopping = supervisor.stop();
  child.emit('exit', 0, null);
  await stopping;
});

test('a hung /health times out even when the sidecar never writes a response', async () => {
  const server = http.createServer(() => {
    // Intentionally never respond: a blocked event loop looks like this.
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    await assert.rejects(
      defaultRequestHealth({ port: address.port, token: 't', timeoutMs: 40 }),
      (error) => error instanceof Error,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a live sidecar whose /health is blocked is degraded and is not restarted', async () => {
  const child = fakeChild();
  let blocked = false;
  const { supervisor, calls, flushScheduled, scheduled } = harness([child], {
    requestHealth: async () => {
      if (!blocked) return { ok: true };
      throw new Error('This operation was aborted');
    },
  });
  child.stdout.write('SIDECAR_READY 43001\n');
  await supervisor.start();
  assert.equal(calls.length, 1);
  assert.equal(supervisor.snapshot().lifecycle, 'healthy');

  blocked = true;
  flushScheduled();
  await Promise.resolve();
  await Promise.resolve();

  const health = supervisor.snapshot();
  assert.equal(health.lifecycle, 'degraded');
  assert.equal(health.processAlive, true);
  assert.equal(health.bridgeResponsive, false);
  assert.match(String(health.reason), /timed out while the sidecar process is still running/);
  assert.equal(calls.length, 1);
  const pending = scheduled.filter((item) => !item.cancelled);
  assert.equal(pending.length > 0, true);
  assert.equal(
    pending.every((item) => item.delayMs === 2_000),
    true,
    'only the heartbeat remains armed; a blocked /health must not schedule a restart',
  );
});

test('an unexpected exit reports a crash and bridge-info waits for one supervised restart', async () => {
  const firstChild = fakeChild();
  const secondChild = fakeChild();
  const crashes = [];
  const { supervisor, calls, flushScheduled } = harness([firstChild, secondChild], {
    onUnexpectedExit: (error) => crashes.push(error.message),
  });
  firstChild.stdout.write('SIDECAR_READY 43001\n');
  await supervisor.start();
  assert.equal(calls.length, 1);

  firstChild.emit('exit', 1, null);
  assert.deepEqual(crashes, ['Sidecar exited unexpectedly (1).']);
  assert.equal(supervisor.snapshot().lifecycle, 'restarting');
  const waiting = supervisor.getBridgeInfo();
  assert.equal(calls.length, 1);

  flushScheduled();
  secondChild.stdout.write('SIDECAR_READY 43002\n');
  assert.equal((await waiting).port, 43002);
  assert.equal(calls.length, 2);
  assert.equal(supervisor.snapshot().lifecycle, 'healthy');
});

test('restart storms stay bounded and land in recovery-required', async () => {
  const kids = Array.from({ length: 8 }, () => fakeChild());
  const { supervisor, calls, flushScheduled } = harness([...kids], { maxRestarts: 5 });
  kids[0].stdout.write('SIDECAR_READY 43001\n');
  await supervisor.start();

  for (let index = 0; index < 5; index += 1) {
    kids[index].emit('exit', 1, null);
    const waiting = supervisor.getBridgeInfo();
    flushScheduled();
    kids[index + 1].stdout.write(`SIDECAR_READY ${43002 + index}\n`);
    await waiting;
  }
  kids[5].emit('exit', 1, null);

  assert.equal(supervisor.snapshot().lifecycle, 'recovery-required');
  assert.equal(calls.length, 6);
  await assert.rejects(supervisor.getBridgeInfo(), /recovery is required/);
  await assert.rejects(supervisor.start(), /recovery is required/);
});

test('intentional shutdown never restarts, respawns, or reports a crash', async () => {
  const child = fakeChild();
  const stderr = new PassThrough();
  let diagnostics = '';
  stderr.on('data', (chunk) => {
    diagnostics += String(chunk);
  });
  const { supervisor, calls, scheduled } = harness([child, fakeChild()], { stderr });
  child.stdout.write('SIDECAR_READY 43001\n');
  await supervisor.start();
  const stopping = supervisor.stop();
  assert.equal(child.killed, true);
  child.emit('exit', 1, null);
  await stopping;

  assert.equal(supervisor.snapshot().lifecycle, 'stopped');
  assert.equal(scheduled.filter((item) => !item.cancelled).length, 0);
  await assert.rejects(supervisor.getBridgeInfo(), /stopped/);
  assert.equal(calls.length, 1);
  assert.equal(diagnostics, '');
});

test('spawn error without exit leaves starting and schedules a bounded restart', async () => {
  const kids = [fakeChild(), fakeChild()];
  const { supervisor, calls, flushScheduled } = harness([...kids]);
  const started = supervisor.start();
  const waiting = supervisor.getBridgeInfo();
  kids[0].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));

  await assert.rejects(started, /failed to start/);
  await assert.rejects(waiting, /failed to start/);
  const failed = supervisor.snapshot();
  assert.equal(failed.lifecycle, 'restarting');
  assert.equal(failed.processAlive, false);
  assert.match(String(failed.reason), /failed to start \(spawn ENOENT\)/);
  assert.equal(calls.length, 1);

  const restarted = supervisor.getBridgeInfo();
  flushScheduled();
  kids[1].stdout.write('SIDECAR_READY 43002\n');
  assert.equal((await restarted).port, 43002);
  assert.equal(calls.length, 2);
  assert.equal(supervisor.snapshot().lifecycle, 'healthy');
});

test('spawn error then a late exit restarts exactly once', async () => {
  const kids = [fakeChild(), fakeChild()];
  const crashes = [];
  const { supervisor, calls, flushScheduled } = harness([...kids], {
    onUnexpectedExit: (error) => crashes.push(error.message),
  });
  const started = supervisor.start();
  kids[0].emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }));
  await assert.rejects(started, /failed to start/);

  const waiting = supervisor.getBridgeInfo();
  kids[0].emit('exit', 1, null);
  assert.equal(calls.length, 1);
  assert.equal(crashes.length, 1);
  assert.match(crashes[0], /failed to start \(spawn EACCES\)/);

  flushScheduled();
  kids[1].stdout.write('SIDECAR_READY 43002\n');
  assert.equal((await waiting).port, 43002);
  assert.equal(calls.length, 2);
  assert.equal(crashes.length, 1);
  assert.equal(supervisor.snapshot().lifecycle, 'healthy');
});

test('repeated spawn failures exhaust the rolling window without looping', async () => {
  const kids = Array.from({ length: 8 }, () => fakeChild());
  const { supervisor, calls, flushScheduled, scheduled } = harness([...kids], { maxRestarts: 5 });
  const started = supervisor.start();
  kids[0].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
  await assert.rejects(started, /failed to start/);

  for (let index = 0; index < 5; index += 1) {
    flushScheduled();
    const pending = supervisor.start();
    kids[index + 1].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    await assert.rejects(pending, /failed to start/);
  }

  const failed = supervisor.snapshot();
  assert.equal(failed.lifecycle, 'recovery-required');
  assert.equal(failed.processAlive, false);
  assert.match(String(failed.reason), /failed to start \(spawn ENOENT\)/);
  assert.equal(calls.length, 6);
  await assert.rejects(supervisor.getBridgeInfo(), /recovery is required/);
  await assert.rejects(supervisor.start(), /recovery is required/);
  const spawned = calls.length;
  flushScheduled();
  assert.equal(calls.length, spawned);
  assert.equal(scheduled.filter((item) => !item.cancelled).length, 0);
});

test('an error during an intentional stop does not restart', async () => {
  const child = fakeChild();
  const { supervisor, calls, scheduled } = harness([child, fakeChild()]);
  const started = supervisor.start();
  const stopping = supervisor.stop();
  child.emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }));
  await stopping;
  await assert.rejects(started);
  assert.equal(supervisor.snapshot().lifecycle, 'stopped');
  assert.equal(scheduled.filter((item) => !item.cancelled).length, 0);
  assert.equal(calls.length, 1);
});

test('terminal admission is bound to the supervised sidecar run', async () => {
  const child = fakeChild();
  child.connected = true;
  const messages = [];
  child.send = (message, callback) => {
    messages.push(message);
    callback();
  };
  const { supervisor } = harness([child]);
  const starting = supervisor.start();
  child.stdout.write('SIDECAR_READY 43123\n');
  await starting;
  const acquiring = supervisor.acquireTerminalAdmission('/repo/wt');
  await new Promise((resolve) => setImmediate(resolve));
  const request = messages[0];
  assert.equal(request.cwd, '/repo/wt');
  child.emit('message', { type: 'terminal.admitted', id: request.id, ok: true });
  const admission = await acquiring;
  admission.requireCurrent();
  const stopping = supervisor.stop();
  assert.throws(() => admission.requireCurrent(), /sidecar stopped/);
  admission.release();
  assert.deepEqual(messages.at(-1), { type: 'terminal.release', id: request.id });
  child.emit('exit', 0, null);
  await stopping;
});

test('power-tier transitions preserve elapsed heartbeat time so visibility toggles cannot starve /health', async () => {
  const child = fakeChild();
  let healthCalls = 0;
  let failHealth = false;
  const { supervisor, scheduled, advance } = harness([child], {
    requestHealth: async () => {
      healthCalls += 1;
      if (failHealth) throw new Error('timeout');
      return { ok: true };
    },
  });
  child.stdout.write('SIDECAR_READY 43001\n');
  await supervisor.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(supervisor.snapshot().lifecycle, 'healthy');
  assert.equal(healthCalls, 1);

  failHealth = true;
  // Toggling hidden and interactive every 5s must not reset the 10s interactive countdown.
  advance(5_000);
  supervisor.setPowerTier('hidden');
  const hiddenPending = scheduled.filter((item) => !item.cancelled);
  assert.equal(hiddenPending.length, 1);
  assert.equal(hiddenPending[0].delayMs, 25_000);

  advance(5_000);
  supervisor.setPowerTier('interactive');
  const interactivePending = scheduled.filter((item) => !item.cancelled);
  assert.equal(interactivePending.length, 1);
  assert.equal(interactivePending[0].delayMs, 0);

  // Firing the immediate due timer polls /health and detects the hung bridge.
  interactivePending[0].cancelled = true;
  interactivePending[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(healthCalls, 2);
  assert.equal(supervisor.snapshot().lifecycle, 'degraded');
  assert.equal(supervisor.snapshot().bridgeResponsive, false);
});
