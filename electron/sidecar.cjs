const crypto = require('node:crypto');
const { createConnectorVault } = require('./connectorVault.cjs');
const { createTerminalAdmissionChannel } = require('./terminalAdmission.cjs');
const { forkUtilitySidecar } = require('./utilitySidecar.cjs');

const READY_PATTERN = /(?:^|\n)SIDECAR_READY (\d+)(?:\n|$)/;
const DEFAULT_READY_TIMEOUT_MS = 15_000;
// A committed worktree removal settles within git's six-second SIGKILL
// deadline, and the sidecar awaits it first in shutdown. Killing the sidecar
// earlier would orphan the removal with neither its kill timer nor its
// admission fence.
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 9_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const DEFAULT_HIDDEN_HEARTBEAT_INTERVAL_MS = 30_000;
const DEFAULT_DEGRADED_HEARTBEAT_INTERVAL_MS = 2_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 1_500;
const DEFAULT_MAX_RESTARTS = 5;
const DEFAULT_RESTART_WINDOW_MS = 60_000;
const DEFAULT_RESTART_BACKOFF_MS = 250;
const DEFAULT_MAX_RESTART_BACKOFF_MS = 5_000;
const FACTORY_API_KEY_REQUEST = 'factoryApiKey.request';
const FACTORY_API_KEY_RESPONSE = 'factoryApiKey.response';
const FACTORY_API_KEY_READ_WARNING =
  'Saved Factory API key could not be read; continuing without it.';

function createSidecarSupervisor(options) {
  const canvasAssetSecret = crypto.randomBytes(32).toString('hex');
  const connectorVault = createConnectorVault({ userData: () => options.userData() });
  const spawnProcess = options.spawnProcess || forkUtilitySidecar;
  const output = options.stdout || process.stdout;
  const errorOutput = options.stderr || process.stderr;
  const readyTimeoutMs = options.readyTimeoutMs || DEFAULT_READY_TIMEOUT_MS;
  const shutdownTimeoutMs = options.shutdownTimeoutMs || DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const fixedHeartbeatIntervalMs = options.heartbeatIntervalMs || null;
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs || DEFAULT_HEARTBEAT_TIMEOUT_MS;
  const maxRestarts = options.maxRestarts || DEFAULT_MAX_RESTARTS;
  const restartWindowMs = options.restartWindowMs || DEFAULT_RESTART_WINDOW_MS;
  const restartBackoffMs = options.restartBackoffMs || DEFAULT_RESTART_BACKOFF_MS;
  const maxRestartBackoffMs = options.maxRestartBackoffMs || DEFAULT_MAX_RESTART_BACKOFF_MS;
  const now = options.now || Date.now;
  const random = options.random || Math.random;
  const requestHealth = options.requestHealth || defaultRequestHealth;
  const schedule =
    options.schedule ||
    ((callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    });

  let child = null;
  let bridgeInfo = null;
  let canvasExportToken = null;
  let pendingStart = null;
  let initialEnvReady = options.initialEnvReady;
  let activeRun = null;
  let lifecycle = 'stopped';
  let processAlive = false;
  let bridgeResponsive = false;
  let lastHeartbeatAt = null;
  let lastReason = null;
  let restartAt = [];
  let readyWaiters = [];
  let currentPowerTier = 'interactive';
  let heartbeatActive = false;
  let heartbeatIntervalMs = 0;
  let lastHeartbeatPollAt = null;
  let cancelHeartbeat = null;
  let cancelRestart = null;
  let stopping = null;
  const listeners = new Set();

  function snapshot() {
    return {
      lifecycle,
      processAlive,
      bridgeResponsive,
      lastHeartbeatAt,
      restartCount: restartsInWindow().length,
      ...(lastReason ? { reason: lastReason } : {}),
      ...(bridgeInfo ? { port: bridgeInfo.port } : {}),
    };
  }

  function nextHeartbeatIntervalMs() {
    if (fixedHeartbeatIntervalMs) return fixedHeartbeatIntervalMs;
    if (lifecycle !== 'healthy') return DEFAULT_DEGRADED_HEARTBEAT_INTERVAL_MS;
    return currentPowerTier === 'interactive'
      ? DEFAULT_HEARTBEAT_INTERVAL_MS
      : DEFAULT_HIDDEN_HEARTBEAT_INTERVAL_MS;
  }

  function setPowerTier(tier) {
    const next = tier === 'hidden' || tier === 'low-power' ? tier : 'interactive';
    if (currentPowerTier === next) return;
    currentPowerTier = next;
    if (heartbeatActive && nextHeartbeatIntervalMs() !== heartbeatIntervalMs) armHeartbeat();
  }

  function setLifecycle(next, reason) {
    if (lifecycle === next && reason === lastReason) return;
    lifecycle = next;
    lastReason = reason ?? null;
    if (heartbeatActive && nextHeartbeatIntervalMs() !== heartbeatIntervalMs) armHeartbeat();
    const current = snapshot();
    for (const listener of listeners) listener(current);
  }

  function subscribe(listener) {
    listeners.add(listener);
    listener(snapshot());
    return () => listeners.delete(listener);
  }

  function restartsInWindow() {
    const cutoff = now() - restartWindowMs;
    restartAt = restartAt.filter((at) => at > cutoff);
    return restartAt;
  }

  function isLiveChild(candidate) {
    return (
      candidate && candidate.exitCode === null && candidate.signalCode === null && !candidate.killed
    );
  }

  function isStopping() {
    return stopping !== null;
  }

  // What closing now would cut off (`working`, `reminders`), and what a sidecar
  // without windows stays for besides (`wakesDue`).
  async function workLeft() {
    // A sidecar coming up may resume the agents an earlier run left working.
    if (lifecycle === 'starting' || lifecycle === 'restarting') {
      throw new Error('The sidecar is starting and cannot report its work yet.');
    }
    const info = bridgeInfo;
    const run = activeRun;
    if (!info || !isLiveChild(child)) return { working: 0, wakesDue: 0 };
    const health = await requestHealth({
      port: info.port,
      token: info.token,
      timeoutMs: heartbeatTimeoutMs,
    });
    if (activeRun !== run) throw new Error('The sidecar stopped before reporting its work.');
    const { workingSessions: working, reportWakesDue: wakesDue, reminders } = health ?? {};
    if (![working, wakesDue].every((count) => Number.isSafeInteger(count) && count >= 0)) {
      throw new Error('Sidecar health did not report its working sessions.');
    }
    return { working, wakesDue, reminders };
  }

  function start() {
    if (lifecycle === 'recovery-required') {
      return Promise.reject(new Error('Sidecar recovery is required.'));
    }
    if (pendingStart) return pendingStart;
    if (bridgeInfo && isLiveChild(child)) return Promise.resolve(bridgeInfo);
    cancelRestart?.();
    cancelRestart = null;
    if (initialEnvReady) {
      const queuedStart = initialEnvReady.then(() => {
        initialEnvReady = null;
        if (pendingStart !== queuedStart) throw new Error('Sidecar startup was cancelled.');
        pendingStart = null;
        return spawnSidecar();
      });
      pendingStart = queuedStart;
      setLifecycle('starting');
      return queuedStart;
    }
    return spawnSidecar();
  }

  function getBridgeInfo() {
    if (bridgeInfo && isLiveChild(child)) return Promise.resolve(bridgeInfo);
    if (pendingStart) return pendingStart;
    if (lifecycle === 'stopped') return Promise.reject(new Error('Sidecar is stopped.'));
    if (lifecycle === 'recovery-required') {
      return Promise.reject(new Error('Sidecar recovery is required.'));
    }
    return new Promise((resolve, reject) => {
      readyWaiters.push({ resolve, reject });
    });
  }

  function resolveWaiters(info) {
    const waiters = readyWaiters;
    readyWaiters = [];
    for (const waiter of waiters) waiter.resolve(info);
  }

  function rejectWaiters(error) {
    const waiters = readyWaiters;
    readyWaiters = [];
    for (const waiter of waiters) waiter.reject(error);
  }

  function spawnSidecar() {
    if (pendingStart) return pendingStart;
    if (isLiveChild(child) && bridgeInfo) return Promise.resolve(bridgeInfo);

    setLifecycle('starting');
    processAlive = true;
    bridgeResponsive = false;
    const token = crypto.randomBytes(32).toString('hex');
    canvasExportToken = crypto.randomBytes(32).toString('hex');
    const env = {
      ...process.env,
      BRIDGE_PORT: process.env.BRIDGE_PORT || '0',
      BRIDGE_TOKEN: token,
      CANVAS_ASSET_SECRET: canvasAssetSecret,
      CANVAS_EXPORT_TOKEN: canvasExportToken,
      DROIDEX_USER_DATA_DIR: options.userData(),
      // A utility process has no stdin to close; main stops the sidecar itself.
      BRIDGE_EXIT_ON_STDIN_CLOSE: '0',
    };
    // An isolated history state dir is only handed down when the launcher
    // provided one (a dev instance beside the main app); otherwise the sidecar
    // keeps the shared ~/.factory/droidex default and any ambient
    // DROIDEX_HISTORY_DIR must not leak through.
    const historyDir = options.historyDir?.();
    if (historyDir) env.DROIDEX_HISTORY_DIR = historyDir;
    else delete env.DROIDEX_HISTORY_DIR;
    // The design compiler resolves esbuild, Tailwind, PostCSS and React from
    // the runtime a packaged app owns. An unpackaged run has none, and an
    // ambient value must not point a checkout at someone else's tree.
    const canvasRuntimeDir = options.canvasRuntimeDir?.();
    if (canvasRuntimeDir) env.DROIDEX_CANVAS_RUNTIME_DIR = canvasRuntimeDir;
    else delete env.DROIDEX_CANVAS_RUNTIME_DIR;
    const agentDesktop = options.agentDesktop?.();
    if (agentDesktop) env.DROIDEX_AGENT_DESKTOP = agentDesktop;
    else delete env.DROIDEX_AGENT_DESKTOP;
    // Its message port is main's private line to this run of the sidecar.
    const nextChild = spawnProcess(options.entryPath(), { cwd: options.cwd(), env });
    const run = {
      child: nextChild,
      intentionalStop: false,
      concluded: false,
      cancelStartup: null,
      resolveExit: null,
    };
    run.exitPromise = new Promise((resolve) => {
      run.resolveExit = resolve;
    });
    child = nextChild;
    activeRun = run;
    run.acquireTerminalAdmission = createTerminalAdmissionChannel(
      nextChild,
      () => activeRun === run,
    );

    const startPromise = new Promise((resolve, reject) => {
      let stdoutBuffer = '';
      let settled = false;
      const timeout = setTimeout(() => {
        fail(new Error(`Sidecar did not become ready within ${readyTimeoutMs}ms.`));
        nextChild.kill();
      }, readyTimeoutMs);
      timeout.unref?.();

      function fail(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (activeRun === run) bridgeInfo = null;
        reject(error);
      }
      run.cancelStartup = () => fail(new Error('Sidecar startup was cancelled.'));

      nextChild.once('error', (error) => {
        const failure = new Error(`Sidecar failed to start (${error.message}).`);
        fail(failure);
        concludeRun(run, failure);
      });
      nextChild.once('exit', (code, signal) => {
        if (!settled) {
          fail(new Error(`Sidecar exited before ready (${code ?? signal ?? 'unknown'}).`));
        }
        const failure =
          run.intentionalStop || lifecycle === 'stopped'
            ? undefined
            : new Error(`Sidecar exited unexpectedly (${code ?? signal}).`);
        concludeRun(run, failure);
      });
      nextChild.stdout.on('data', (chunk) => {
        const text = String(chunk);
        output.write(text);
        if (settled || activeRun !== run) return;
        stdoutBuffer = `${stdoutBuffer}${text}`.slice(-512);
        const match = stdoutBuffer.match(READY_PATTERN);
        if (!match) return;
        const port = Number(match[1]);
        if (!Number.isInteger(port) || port < 1 || port > 65_535) {
          fail(new Error(`Sidecar reported an invalid port: ${match[1]}.`));
          nextChild.kill();
          return;
        }
        settled = true;
        clearTimeout(timeout);
        bridgeInfo = { port, token };
        bridgeResponsive = true;
        setLifecycle('healthy');
        startHeartbeat();
        resolve(bridgeInfo);
        resolveWaiters(bridgeInfo);
      });
      nextChild.stderr.on('data', (chunk) => {
        const text = String(chunk);
        errorOutput.write(text);
      });
      // Answers go back to the run that asked, never to a later one, and work
      // it asked for stops changing pages once it has exited or been stopped.
      nextChild.on?.('message', (message) => {
        if (isFactoryApiKeyRequest(message)) {
          answerFactoryApiKey(nextChild, run);
          return;
        }
        // A sidecar closing as the answer goes out simply never gets it.
        const send = (reply) => {
          if (nextChild.connected) nextChild.send(reply, () => undefined);
        };
        if (connectorVault.answer(message, send)) return;
        options.onMessage?.(message, send, () => activeRun !== run);
      });
    });
    const wrappedStart = startPromise.finally(() => {
      if (pendingStart === wrappedStart) pendingStart = null;
    });
    pendingStart = wrappedStart;
    return pendingStart;
  }

  function answerFactoryApiKey(targetChild, targetRun) {
    void Promise.resolve()
      .then(() => options.readFactoryApiKey?.() ?? null)
      .then(
        (apiKey) => {
          sendFactoryApiKey(targetChild, targetRun, { apiKey });
        },
        () => {
          errorOutput.write(`${FACTORY_API_KEY_READ_WARNING}\n`);
          sendFactoryApiKey(targetChild, targetRun, { apiKey: null });
        },
      );
  }

  function sendFactoryApiKey(targetChild, targetRun, response) {
    if (activeRun !== targetRun || !targetChild.connected) return;
    try {
      targetChild.send({ type: FACTORY_API_KEY_RESPONSE, ...response }, () => undefined);
    } catch {
      // The run is already closing; its replacement asks for the key itself.
    }
  }

  function concludeRun(run, failure) {
    if (run.concluded) return;
    run.concluded = true;
    run.resolveExit?.();
    if (activeRun === run) {
      activeRun = null;
      child = null;
      bridgeInfo = null;
      processAlive = false;
      bridgeResponsive = false;
      stopHeartbeat();
    }
    if (!failure || run.intentionalStop || lifecycle === 'stopped') return;
    errorOutput.write(`${failure.message}\n`);
    options.onUnexpectedExit?.(failure);
    scheduleRestart(failure.message);
  }

  function scheduleRestart(reason) {
    const attempts = restartsInWindow();
    if (attempts.length >= maxRestarts) {
      setLifecycle('recovery-required', reason);
      rejectWaiters(new Error('Sidecar recovery is required.'));
      return;
    }
    restartAt.push(now());
    setLifecycle('restarting', reason);
    const delay = restartDelayMs(attempts.length);
    cancelRestart?.();
    cancelRestart = schedule(() => {
      cancelRestart = null;
      if (lifecycle !== 'restarting') return;
      void start().catch((error) => {
        errorOutput.write(`${error.message}\n`);
        // Spawn `error` and process `exit` already scheduled via concludeRun.
        if (cancelRestart) return;
        if (lifecycle === 'restarting' || lifecycle === 'starting') {
          scheduleRestart(error.message);
        }
      });
    }, delay);
  }

  function restartDelayMs(attempt) {
    const exponential = Math.min(restartBackoffMs * 2 ** attempt, maxRestartBackoffMs);
    return exponential + random() * restartBackoffMs;
  }

  function pollHeartbeat() {
    const info = bridgeInfo;
    const run = activeRun;
    if (!info || !run || lifecycle === 'stopped' || lifecycle === 'recovery-required') return;
    lastHeartbeatPollAt = now();
    void requestHealth({
      port: info.port,
      token: info.token,
      timeoutMs: heartbeatTimeoutMs,
    }).then(
      () => {
        if (activeRun !== run) return;
        lastHeartbeatAt = now();
        bridgeResponsive = true;
        if (lifecycle === 'degraded' || lifecycle === 'starting') setLifecycle('healthy');
      },
      () => {
        // A missed or slow /health while the child is still alive is
        // degraded, never death. Only the process `exit` handler restarts.
        // The JSON body is unused: busy vs gone is HTTP success vs timeout.
        if (activeRun !== run || !processAlive) return;
        bridgeResponsive = false;
        if (lifecycle === 'healthy' || lifecycle === 'starting') {
          setLifecycle(
            'degraded',
            'Bridge heartbeat timed out while the sidecar process is still running.',
          );
        }
      },
    );
  }

  function armHeartbeat() {
    if (!heartbeatActive) return;
    cancelHeartbeat?.();
    const intervalMs = nextHeartbeatIntervalMs();
    heartbeatIntervalMs = intervalMs;
    const elapsedMs = lastHeartbeatPollAt === null ? 0 : Math.max(0, now() - lastHeartbeatPollAt);
    const delayMs = Math.max(0, intervalMs - elapsedMs);
    cancelHeartbeat = schedule(() => {
      cancelHeartbeat = null;
      heartbeatIntervalMs = 0;
      if (!heartbeatActive) return;
      pollHeartbeat();
      armHeartbeat();
    }, delayMs);
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeatActive = true;
    pollHeartbeat();
    armHeartbeat();
  }

  function stopHeartbeat() {
    heartbeatActive = false;
    heartbeatIntervalMs = 0;
    lastHeartbeatPollAt = null;
    cancelHeartbeat?.();
    cancelHeartbeat = null;
  }

  function stop() {
    cancelRestart?.();
    cancelRestart = null;
    stopHeartbeat();
    const current = child;
    const run = activeRun;
    if (run && run.child === current) {
      run.intentionalStop = true;
      run.cancelStartup?.();
      activeRun = null;
    }
    child = null;
    bridgeInfo = null;
    pendingStart = null;
    processAlive = false;
    bridgeResponsive = false;
    setLifecycle('stopped');
    rejectWaiters(new Error('Sidecar is stopped.'));
    // A child killed for a failed startup can still be running, so it is waited for too.
    if (!current) return stopping ?? Promise.resolve();
    current.kill('SIGTERM');
    let timeout;
    const forcedExit = new Promise((resolve) => {
      timeout = setTimeout(() => {
        if (current.exitCode === null && current.signalCode === null) current.kill('SIGKILL');
        resolve();
      }, shutdownTimeoutMs);
      timeout.unref?.();
    });
    const exited = Promise.race([run?.exitPromise ?? Promise.resolve(), forcedExit]).finally(() => {
      clearTimeout(timeout);
    });
    // A run started while an earlier one stops must not let that earlier exit be forgotten.
    const allExited = Promise.all([stopping, exited]).then(() => {
      if (stopping === allExited) stopping = null;
    });
    stopping = allExited;
    return allExited;
  }

  function registerIpc(desktopIpc) {
    desktopIpc.handle('bridge-info', getBridgeInfo);
    desktopIpc.handle('sidecar-status', snapshot);
  }

  return {
    registerIpc,
    start,
    getBridgeInfo,
    canvasAssetSecret: () => canvasAssetSecret,
    canvasExportToken: () => canvasExportToken,
    stop,
    setPowerTier,
    snapshot,
    subscribe,
    isStopping,
    workLeft,
    async acquireTerminalAdmission(cwd) {
      await getBridgeInfo();
      if (!activeRun) throw new Error('Terminal admission is unavailable.');
      return activeRun.acquireTerminalAdmission(cwd);
    },
  };
}

async function defaultRequestHealth({ port, token, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/health?token=${token}`, {
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Sidecar health returned ${String(response.status)}.`);
    // The heartbeat needs only HTTP 200; a quit reads the work left.
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function isFactoryApiKeyRequest(message) {
  return (
    message !== null && typeof message === 'object' && message.type === FACTORY_API_KEY_REQUEST
  );
}

module.exports = { createSidecarSupervisor, defaultRequestHealth };
