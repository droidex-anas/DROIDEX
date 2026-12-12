import { IpcDaemonClientTransport, type DaemonIpcMessageChannel } from '@factory/droid-sdk/node';
import { spawn, type ChildProcess } from 'node:child_process';
import { applyBackgroundPriority, backgroundInvocation } from './processes/subprocessPriority.js';

const DEFAULT_READY_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 5_000;
const MAX_STDERR_BYTES = 8 * 1024;

export interface DroidDaemonSpawnOptions {
  droidExecPath: string;
  droidExecExtraArgs?: string[];
  env?: Record<string, string>;
  readyTimeoutMs?: number;
}

export interface SpawnedDroidDaemon {
  readonly transport: IpcDaemonClientTransport;
  isAlive(): boolean;
  onExit(listener: (error: Error) => void): () => void;
  close(): Promise<void>;
}

// Spawns a shared `droid daemon --listen ipc` process with exact environment
// isolation, lowered OS scheduling priority, and an IPC channel ready for
// DaemonClient / DaemonSessionController.
export async function spawnDroidDaemon(
  options: DroidDaemonSpawnOptions,
): Promise<SpawnedDroidDaemon> {
  const spawnEnv = buildDaemonEnv(options.env);
  const daemonArgs = [
    ...(options.droidExecExtraArgs ?? []),
    'daemon',
    '--listen',
    'ipc',
    '--parent-pid',
    String(process.pid),
  ];
  const wrapped = backgroundInvocation(options.droidExecPath, daemonArgs, {
    env: spawnEnv,
  });

  const child = spawn(wrapped.command, wrapped.args, {
    env: spawnEnv,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });

  try {
    applyBackgroundPriority(child);
  } catch (error) {
    await terminateChild(child);
    throw error;
  }

  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    if (stderr.length < MAX_STDERR_BYTES)
      stderr += chunk.slice(0, MAX_STDERR_BYTES - stderr.length);
  });

  try {
    await waitForDaemonReady(
      child,
      options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS,
      () => stderr,
    );
  } catch (error) {
    await terminateChild(child);
    throw error;
  }

  const exitListeners = new Set<(error: Error) => void>();
  let closing = false;
  let exited = child.exitCode !== null || child.signalCode !== null;
  let exitError: Error | undefined;

  const notifyExit = (error: Error) => {
    if (exited) return;
    exited = true;
    exitError = error;
    if (closing) return;
    for (const listener of exitListeners) listener(error);
  };

  child.on('error', (error) => {
    notifyExit(error instanceof Error ? error : new Error(String(error)));
  });
  child.on('exit', (code, signal) => {
    notifyExit(formatExitError(code, signal, stderr));
  });

  const channel = createChildIpcChannel(child);
  const transport = new IpcDaemonClientTransport(channel);

  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closing = true;
    exitListeners.clear();
    transport.disconnect();
    closePromise = terminateChild(child);
    return closePromise;
  };

  return {
    transport,
    isAlive(): boolean {
      return !closing && !exited && child.exitCode === null && child.signalCode === null;
    },
    onExit(listener: (error: Error) => void): () => void {
      if (exitError && !closing) {
        listener(exitError);
        return () => undefined;
      }
      exitListeners.add(listener);
      return () => {
        exitListeners.delete(listener);
      };
    },
    close,
  };
}

function buildDaemonEnv(
  env: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!env) return undefined;
  return {
    FACTORY_DROID_AUTO_UPDATE_ENABLED: 'false',
    ...env,
  };
}

function isDaemonReadyMessage(message: unknown): boolean {
  return (
    Boolean(message) &&
    typeof message === 'object' &&
    !Array.isArray(message) &&
    (message as Record<string, unknown>).type === 'factory.daemon.ready'
  );
}

function waitForDaemonReady(
  child: ChildProcess,
  timeoutMs: number,
  getStderr: () => string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('error', onError);
      child.off('exit', onExit);
    };
    const onMessage = (message: unknown) => {
      if (!isDaemonReadyMessage(message)) return;
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(formatExitError(code, signal, getStderr()));
    };
    const timer = setTimeout(() => {
      cleanup();
      const detail = getStderr().trim();
      const timeoutSeconds = String(Math.round(timeoutMs / 1000));
      reject(
        new Error(
          detail
            ? `Droid daemon did not become ready within ${timeoutSeconds}s: ${detail}`
            : `Droid daemon did not become ready within ${timeoutSeconds}s.`,
        ),
      );
    }, timeoutMs);
    timer.unref();

    child.on('message', onMessage);
    child.on('error', onError);
    child.on('exit', onExit);
  });
}

function createChildIpcChannel(child: ChildProcess): DaemonIpcMessageChannel {
  return {
    isAvailable: () =>
      typeof child.send === 'function' &&
      child.connected &&
      child.exitCode === null &&
      child.signalCode === null,
    sendMessage(message: string): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        if (typeof child.send !== 'function' || !child.connected) {
          reject(new Error('Droid daemon IPC channel is not connected'));
          return;
        }
        child.send(message, undefined, undefined, (error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
    onMessage(callback: (message: string) => void): () => void {
      const listener = (message: unknown) => {
        if (typeof message === 'string') callback(message);
      };
      child.on('message', listener);
      return () => {
        child.off('message', listener);
      };
    },
    onDisconnect(callback: () => void): () => void {
      let fired = false;
      const listener = () => {
        if (fired) return;
        fired = true;
        callback();
      };
      child.on('disconnect', listener);
      child.on('exit', listener);
      return () => {
        child.off('disconnect', listener);
        child.off('exit', listener);
      };
    },
  };
}

function formatExitError(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
): Error {
  const how = signal ? `signal ${signal}` : `code ${String(code ?? 'unknown')}`;
  const detail = stderr.trim();
  return new Error(
    detail ? `Droid daemon exited (${how}): ${detail}` : `Droid daemon exited (${how})`,
  );
}

function terminateChild(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      child.off('exit', finish);
      resolve();
    };
    const killTimer = setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      } catch {
        // Best-effort escalation; child may already be gone.
      }
      finish();
    }, KILL_GRACE_MS);
    killTimer.unref();

    child.once('exit', finish);
    if (child.connected) {
      try {
        child.disconnect();
      } catch {
        // IPC channel may already be closed.
      }
    }
    try {
      if (!child.kill('SIGTERM') && (child.exitCode !== null || child.signalCode !== null)) {
        finish();
      }
    } catch {
      finish();
    }
  });
}
