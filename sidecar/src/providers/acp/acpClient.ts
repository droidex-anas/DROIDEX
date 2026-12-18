import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Writable } from 'node:stream';
import {
  ClientApp,
  ndJsonStream,
  RequestError,
  type ClientCapabilities,
  type ClientConnection,
  type InitializeResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import {
  applyBackgroundPriority,
  backgroundInvocation,
} from '../../processes/subprocessPriority.js';

interface AcpClientOptions {
  label: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  windowsVerbatimArguments?: boolean;
  filterJsonRpcStdout?: boolean;
  clientCapabilities: ClientCapabilities;
  initializeMeta?: Record<string, unknown>;
  update: (notification: SessionNotification) => void;
  permission: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
  configureApp?: (app: ClientApp) => void;
  wrapLaunchError?: (failure: Error) => Error;
  isLaunchError?: (error: unknown) => boolean;
}

export class AcpClient {
  readonly connection: ClientConnection;
  readonly closed: Promise<Error | undefined>;
  private readonly child: ChildProcessWithoutNullStreams;
  private stderr = '';
  private stopping = false;
  private inputFailure?: NodeJS.Timeout;
  private failure?: Error;
  private settle!: (error: Error | undefined) => void;
  private stopPromise?: Promise<void>;
  isClosed = false;

  constructor(private readonly options: AcpClientOptions) {
    this.closed = new Promise((resolve) => {
      this.settle = resolve;
    });
    const launch = backgroundInvocation(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
    });
    this.child = spawn(launch.command, launch.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: 'pipe',
      windowsVerbatimArguments: options.windowsVerbatimArguments,
    });
    applyBackgroundPriority(this.child);
    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    const app = new ClientApp()
      .onNotification('session/update', ({ params }) => {
        options.update(params);
      })
      .onRequest('session/request_permission', ({ params }) => options.permission(params));
    options.configureApp?.(app);
    const readable = options.filterJsonRpcStdout
      ? jsonRpcLines(this.child.stdout)
      : rawStdoutStream(this.child.stdout);
    this.connection = app.connect(ndJsonStream(Writable.toWeb(this.child.stdin), readable));
    this.child.stdin.on('error', (error) => {
      this.deferInputFailure(error);
    });
    this.child.stdin.on('close', () => {
      this.deferInputFailure(new Error(`${options.label} closed its input.`));
    });
    this.child.on('error', (error) => {
      this.finish(error);
    });
    const exited = (code: number | null, signal: NodeJS.Signals | null) => {
      const detail = this.stderr.trim() ? ` ${this.stderr.trim()}` : '';
      this.finish(
        this.stopping
          ? undefined
          : new Error(`${options.label} exited (${signal ?? String(code)}).${detail}`),
      );
    };
    // A descendant that inherited stdout or stderr can hold 'close' back for its
    // whole life; give the pipes a moment to drain, then settle on the exit.
    let drain: NodeJS.Timeout | undefined;
    this.child.on('exit', (code, signal) => {
      drain = setTimeout(() => {
        exited(code, signal);
      }, 500);
      drain.unref();
    });
    this.child.on('close', (code, signal) => {
      clearTimeout(drain);
      exited(code, signal);
    });
    void this.connection.closed.then(() => {
      if (!this.stopping && !this.isClosed) this.child.kill('SIGKILL');
    });
  }

  get process(): { pid: number; isAlive(): boolean } | undefined {
    const pid = this.child.pid;
    return pid === undefined ? undefined : { pid, isAlive: () => !this.isClosed };
  }

  async initialize(signal?: AbortSignal): Promise<InitializeResponse> {
    try {
      return await this.connection.agent.request(
        'initialize',
        {
          protocolVersion: 1,
          clientInfo: { name: 'droidex', version: '1.0.0' },
          clientCapabilities: this.options.clientCapabilities,
          ...(this.options.initializeMeta ? { _meta: this.options.initializeMeta } : {}),
        },
        signal ? { cancellationSignal: signal, stopWaitingOnCancel: true } : undefined,
      );
    } catch (error) {
      if (this.options.wrapLaunchError && !(error instanceof RequestError)) {
        const failure =
          this.failure ??
          (this.connection.signal.aborted && !this.isClosed ? await this.closed : undefined);
        if (failure) throw this.options.wrapLaunchError(failure);
      }
      throw error;
    }
  }

  async diagnostic(error: unknown): Promise<Error> {
    if (this.options.isLaunchError?.(error) && error instanceof Error) return error;
    if (this.connection.signal.aborted && !this.isClosed) await this.closed;
    return this.failure ?? (error instanceof Error ? error : new Error(String(error)));
  }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.connection.close();
    this.stopPromise = (async () => {
      if (this.isClosed) return;
      this.child.kill();
      const timer = setTimeout(() => this.child.kill('SIGKILL'), 1000);
      try {
        await this.closed;
      } finally {
        clearTimeout(timer);
      }
    })();
    return this.stopPromise;
  }

  private deferInputFailure(error: Error): void {
    if (this.isClosed || this.stopping || this.inputFailure) return;
    // A closing process normally emits exit/close with the stderr that explains
    // the crash. Give that path the first chance to own the failure.
    this.inputFailure = setTimeout(() => {
      this.child.kill('SIGKILL');
      this.finish(error);
    }, 500);
    this.inputFailure.unref();
  }

  private finish(error: Error | undefined): void {
    if (this.isClosed) return;
    this.isClosed = true;
    if (this.inputFailure) clearTimeout(this.inputFailure);
    this.failure = error;
    this.connection.close(error);
    // An orphan that inherited the pipes would otherwise keep them, and the sidecar, alive.
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
    this.settle(error);
  }
}

function rawStdoutStream(
  stdout: ChildProcessWithoutNullStreams['stdout'],
): ReadableStream<Uint8Array> {
  const output = stdout[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await output.next();
      if (chunk.done) controller.close();
      else controller.enqueue(new Uint8Array(chunk.value));
    },
    async cancel() {
      await output.return?.();
    },
  });
}

// Plugins can write plain stdout lines; JSON-RPC frames are objects.
function jsonRpcLines(
  stdout: ChildProcessWithoutNullStreams['stdout'],
): ReadableStream<Uint8Array> {
  const chunks: AsyncIterableIterator<Uint8Array> = stdout[Symbol.asyncIterator]();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffered = '';
  let inputDone = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const end = buffered.indexOf('\n');
        if (end >= 0) {
          const line = buffered.slice(0, end);
          buffered = buffered.slice(end + 1);
          if (!isJsonObjectLine(line)) continue;
          controller.enqueue(encoder.encode(`${line}\n`));
          return;
        }
        if (inputDone) {
          if (!buffered) {
            controller.close();
            return;
          }
          const line = buffered;
          buffered = '';
          if (!isJsonObjectLine(line)) continue;
          controller.enqueue(encoder.encode(line));
          return;
        }
        const chunk = await chunks.next();
        if (chunk.done) {
          inputDone = true;
          buffered += decoder.decode();
        } else {
          buffered += decoder.decode(chunk.value, { stream: true });
        }
      }
    },
    async cancel() {
      await chunks.return?.();
    },
  });
}

function isJsonObjectLine(line: string): boolean {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}
