import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Writable } from 'node:stream';
import {
  ClientApp,
  ndJsonStream,
  RequestError,
  type ClientConnection,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type InitializeResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import {
  applyBackgroundPriority,
  backgroundInvocation,
} from '../../processes/subprocessPriority.js';
import { wrapOpenCodeInvocation } from './opencodeExecutable.js';
import { openCodeEnvironment, type OpenCodePolicy } from './opencodePermissionConfig.js';

export class OpenCodeLaunchError extends Error {
  constructor(cause: Error) {
    super(cause.message, { cause });
    this.name = 'OpenCodeLaunchError';
  }
}

export function openCodeAuthRequiredError(error: unknown): Error | undefined {
  if (error instanceof RequestError && error.code === -32000)
    return new Error(
      'OpenCode requires authentication. Run `opencode auth login` in the terminal, then retry.',
    );
  return undefined;
}

export class OpenCodeClient {
  readonly connection: ClientConnection;
  readonly closed: Promise<Error | undefined>;
  private readonly child: ChildProcessWithoutNullStreams;
  private stderr = '';
  private stopping = false;
  private failure: Error | undefined;
  private settle!: (error: Error | undefined) => void;
  private stopPromise?: Promise<void>;
  isClosed = false;

  constructor(
    executable: string,
    cwd: string,
    handlers: {
      update: (notification: SessionNotification) => void;
      permission: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
      elicitation: (
        request: CreateElicitationRequest,
        signal: AbortSignal,
      ) => Promise<CreateElicitationResponse>;
    },
    version?: string,
    policy: OpenCodePolicy = 'session',
    extraEnv?: Readonly<Record<string, string>>,
  ) {
    this.closed = new Promise((resolve) => {
      this.settle = resolve;
    });
    const invocation = wrapOpenCodeInvocation(executable, ['acp']);
    const env = openCodeEnvironment(process.env, policy, extraEnv, version);
    const launch = backgroundInvocation(invocation.execPath, invocation.execArgs, { cwd, env });
    this.child = spawn(launch.command, launch.args, {
      cwd,
      env,
      stdio: 'pipe',
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
    applyBackgroundPriority(this.child);
    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    this.connection = new ClientApp()
      .onNotification('session/update', ({ params }) => {
        handlers.update(params);
      })
      .onRequest('session/request_permission', ({ params }) => handlers.permission(params))
      .onRequest('elicitation/create', ({ params, signal }) => handlers.elicitation(params, signal))
      .connect(ndJsonStream(Writable.toWeb(this.child.stdin), jsonRpcLines(this.child.stdout)));
    this.child.on('error', (error) => {
      this.finish(error);
    });
    const exited = (code: number | null, signal: NodeJS.Signals | null) => {
      this.finish(
        this.stopping
          ? undefined
          : new Error(
              `OpenCode exited (${signal ?? String(code)}).${this.stderr.trim() ? ` ${this.stderr.trim()}` : ''}`,
            ),
      );
    };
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
          clientCapabilities: {
            terminal: false,
            session: { compaction: {} },
            elicitation: { form: {} },
          },
        },
        signal ? { cancellationSignal: signal, stopWaitingOnCancel: true } : undefined,
      );
    } catch (error) {
      // A process that cannot start or exits before answering initialize is an
      // executable failure; a JSON-RPC rejection is not. stdout can close before
      // the child close event records that failure, so wait for the process.
      if (!(error instanceof RequestError)) {
        const failure =
          this.failure ??
          (this.connection.signal.aborted && !this.isClosed ? await this.closed : undefined);
        if (failure) throw new OpenCodeLaunchError(failure);
      }
      throw error;
    }
  }

  async diagnostic(error: unknown): Promise<Error> {
    if (error instanceof OpenCodeLaunchError) return error;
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

  private finish(error: Error | undefined): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.failure = error;
    this.connection.close(error);
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
    this.settle(error);
  }
}

// OpenCode plugins can write plain stdout lines; JSON-RPC frames are objects.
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
