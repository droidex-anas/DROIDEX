// Starts DROIDEX's engine as a child of the headless worker on first need,
// talks to it over its existing loopback bridge + token, restarts it if it
// crashes, and ends it when idle or whenever the worker exits.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { errMsg } from './errors.js';

/** Runtime files that must stay beside worker.mjs at the same version. */
export const ENGINE_FILES = ['sidecar.mjs', 'historyPersistenceWorker.mjs'] as const;

const READY_LINE = /^SIDECAR_READY\s+(\d+)$/;
const DEFAULT_IDLE_MS = 10 * 60_000;
const DEFAULT_START_TIMEOUT_MS = 30_000;
// Slightly above the engine's 8 s shutdown force-exit timer.
const DEFAULT_STOP_TIMEOUT_MS = 9_000;
const HEALTH_TIMEOUT_MS = 5_000;
const STDERR_TAIL_CHARS = 4_096;

export interface WorkerEngineBridge {
  readonly port: number;
  readonly token: string;
}

export interface WorkerEngineOptions {
  /** Isolated folder for the engine's DROIDEX_USER_DATA_DIR and history/. */
  dataDir: string;
  /** Path to sidecar.mjs (or index.ts under tsx). Defaults beside this file. */
  entry?: string;
  /** Stop the engine after nothing is working or waiting for this long. */
  idleMs?: number;
  idleCheckMs?: number;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

interface ActiveEngine {
  child: ChildProcess;
  port: number;
  token: string;
  lastBusyAt: number;
  idleTimer?: ReturnType<typeof setInterval>;
  checkingIdle: boolean;
}

interface StartingEngine {
  child: ChildProcess | null;
  promise: Promise<WorkerEngineBridge>;
}

interface HealthSnapshot {
  workingSessions?: number;
  waitingSessions?: number;
  reportWakesDue?: number;
}

function isHealthBusy(health: HealthSnapshot): boolean {
  return (
    (health.workingSessions ?? 0) > 0 ||
    (health.waitingSessions ?? 0) > 0 ||
    (health.reportWakesDue ?? 0) > 0
  );
}

const defaultEntry = () =>
  fileURLToPath(
    new URL(import.meta.url.endsWith('.ts') ? './index.ts' : './sidecar.mjs', import.meta.url),
  );

export class WorkerEngine {
  private readonly entry: string;
  private readonly idleMs: number;
  private readonly idleCheckMs: number;
  private readonly startTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private disposed = false;
  private active: ActiveEngine | null = null;
  private starting: StartingEngine | null = null;
  private stopping: Promise<void> | null = null;

  constructor(private readonly options: WorkerEngineOptions) {
    this.entry = options.entry ?? defaultEntry();
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.idleCheckMs =
      options.idleCheckMs ?? Math.min(60_000, Math.max(50, Math.floor(this.idleMs / 2)));
    this.startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
  }

  get isRunning(): boolean {
    return this.active !== null;
  }

  get pid(): number | undefined {
    return this.active?.child.pid;
  }

  /** Starts the engine if needed and returns its loopback bridge port and token. */
  async ensure(): Promise<WorkerEngineBridge> {
    if (this.stopping) await this.stopping;
    if (this.disposed) throw new Error('The worker is stopping.');
    if (this.active) {
      this.active.lastBusyAt = Date.now();
      return { port: this.active.port, token: this.active.token };
    }
    if (this.starting) return this.starting.promise;

    const slot: StartingEngine = {
      child: null,
      promise: Promise.resolve({ port: 0, token: '' }),
    };
    slot.promise = this.spawnAndWait(slot);
    this.starting = slot;
    return slot.promise;
  }

  /** Stops the engine and prevents future starts. Safe to call repeatedly. */
  async close(): Promise<void> {
    this.disposed = true;
    const targets: ChildProcess[] = [];
    if (this.active) {
      clearInterval(this.active.idleTimer);
      targets.push(this.active.child);
      this.active = null;
    }
    if (this.starting) {
      if (this.starting.child) targets.push(this.starting.child);
      this.starting = null;
    }
    await Promise.all([this.stopping, ...targets.map((child) => this.terminate(child))]);
  }

  private async spawnAndWait(slot: StartingEngine): Promise<WorkerEngineBridge> {
    try {
      await mkdir(this.options.dataDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      if (this.starting === slot) this.starting = null;
      throw error;
    }
    if (this.disposed || this.starting !== slot) throw new Error('The worker is stopping.');

    const token = randomBytes(32).toString('hex');
    const env: NodeJS.ProcessEnv = {
      ...(this.options.env ?? process.env),
      DROIDEX_USER_DATA_DIR: this.options.dataDir,
      DROIDEX_HISTORY_DIR: join(this.options.dataDir, 'history'),
      BRIDGE_PORT: '0',
      BRIDGE_TOKEN: token,
      CANVAS_ASSET_SECRET: randomBytes(32).toString('hex'),
      BRIDGE_EXIT_ON_STDIN_CLOSE: '1',
    };
    delete env.DROIDEX_AGENT_DESKTOP;
    delete env.CANVAS_EXPORT_TOKEN;

    const fromSource = this.entry.endsWith('.ts');
    const args = fromSource ? ['--import', 'tsx', this.entry] : [this.entry];
    const child = spawn(process.execPath, args, {
      cwd: fromSource ? dirname(dirname(this.entry)) : undefined,
      env,
      // Pipe stdin without IPC: no Electron parent channel, and the kernel
      // closes stdin on SIGKILL so the engine never survives a dead worker.
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => undefined);
    slot.child = child;
    return this.awaitReady(child, token);
  }

  private awaitReady(child: ChildProcess, token: string): Promise<WorkerEngineBridge> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let stderrTail = '';
      const stdout = child.stdout ? createInterface({ input: child.stdout }) : undefined;
      const cleanup = () => {
        clearTimeout(timer);
        stdout?.close();
        child.stderr?.off('data', onStderr);
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (this.starting?.child === child) this.starting = null;
        reject(error);
      };
      const onStderr = (chunk: Buffer | string) => {
        stderrTail = (stderrTail + String(chunk)).slice(-STDERR_TAIL_CHARS);
      };
      child.stderr?.on('data', onStderr);

      const timer = setTimeout(() => {
        void this.terminate(child);
        fail(
          new Error(
            `DROIDEX engine did not become ready within ${String(this.startTimeoutMs)} ms.`,
          ),
        );
      }, this.startTimeoutMs);
      timer.unref();

      stdout?.on('line', (line) => {
        const match = READY_LINE.exec(line.trim());
        if (!match || settled) return;
        const port = Number(match[1]);
        settled = true;
        cleanup();
        if (this.disposed || this.starting?.child !== child) {
          void this.terminate(child);
          reject(new Error('The worker is stopping.'));
          return;
        }
        // Keep pipes draining after readiness so verbose engine logs never block on a full buffer.
        child.stdout?.resume();
        child.stderr?.resume();
        this.starting = null;
        const active: ActiveEngine = {
          child,
          port,
          token,
          lastBusyAt: Date.now(),
          checkingIdle: false,
        };
        active.idleTimer = setInterval(() => {
          void this.checkIdle(active);
        }, this.idleCheckMs);
        active.idleTimer.unref();
        this.active = active;
        resolve({ port, token });
      });

      child.once('error', (error) => {
        this.detachActive(child);
        fail(new Error(`DROIDEX engine failed to start: ${errMsg(error)}`));
      });

      child.once('exit', (code, signal) => {
        this.detachActive(child);
        const detail = stderrTail.trim() ? `\n${stderrTail.trim()}` : '';
        fail(
          new Error(
            `DROIDEX engine exited before ready (code=${String(code)}, signal=${String(signal)}).${detail}`,
          ),
        );
      });
    });
  }

  private detachActive(child: ChildProcess): void {
    if (this.active?.child !== child) return;
    clearInterval(this.active.idleTimer);
    this.active = null;
  }

  private async checkIdle(target: ActiveEngine): Promise<void> {
    if (this.active !== target || this.disposed || this.stopping || target.checkingIdle) return;
    target.checkingIdle = true;
    try {
      const response = await fetch(
        `http://127.0.0.1:${String(target.port)}/health?token=${encodeURIComponent(target.token)}`,
        { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) },
      );
      if (!response.ok || this.active !== target) return;
      const health = (await response.json()) as HealthSnapshot;
      if (this.active !== target) return;
      if (isHealthBusy(health)) {
        target.lastBusyAt = Date.now();
        return;
      }
      if (Date.now() - target.lastBusyAt >= this.idleMs) {
        void this.stopIdle(target);
      }
    } catch {
      // Transient health read error or engine exiting; exit handler clears active.
    } finally {
      target.checkingIdle = false;
    }
  }

  private stopIdle(target: ActiveEngine): Promise<void> {
    if (this.active !== target) return Promise.resolve();
    clearInterval(target.idleTimer);
    this.active = null;
    const stop = this.terminate(target.child).finally(() => {
      if (this.stopping === stop) this.stopping = null;
    });
    this.stopping = stop;
    return stop;
  }

  private async terminate(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').then(() => undefined);
    try {
      child.stdin?.end();
      child.kill('SIGTERM');
    } catch {
      return;
    }
    let forceKill: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      forceKill = setTimeout(() => {
        resolve('timeout');
      }, this.stopTimeoutMs);
      forceKill.unref();
    });
    const outcome = await Promise.race([exited.then(() => 'exited' as const), timedOut]);
    clearTimeout(forceKill);
    if (outcome === 'timeout') {
      try {
        child.kill('SIGKILL');
      } catch {
        return;
      }
      let finalCap: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          finalCap = setTimeout(resolve, 2_000);
          finalCap.unref();
        }),
      ]);
      clearTimeout(finalCap);
    }
  }
}
