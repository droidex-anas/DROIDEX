import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Writable } from 'node:stream';
import {
  ClientApp,
  ndJsonStream,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type InitializeResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import { childEnv } from '../../childEnv.js';

export class OpenCodeClient {
  readonly connection: ReturnType<ClientApp['connect']>;
  readonly closed: Promise<Error | undefined>;
  private readonly child: ChildProcessWithoutNullStreams;
  private stderr = '';
  private stopping = false;
  private failure?: Error;
  private settle!: (error: Error | undefined) => void;
  private stopPromise?: Promise<void>;
  isClosed = false;

  constructor(
    executable: string,
    cwd: string,
    handlers: {
      update: (notification: SessionNotification) => void;
      permission: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
      elicitation: (request: CreateElicitationRequest) => Promise<CreateElicitationResponse>;
    },
  ) {
    this.closed = new Promise((resolve) => {
      this.settle = resolve;
    });
    this.child = spawn(executable, ['acp'], { cwd, env: childEnv(), stdio: 'pipe' });
    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    const output = this.child.stdout[Symbol.asyncIterator]();
    const readable = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = await output.next();
        if (chunk.done) controller.close();
        else controller.enqueue(new Uint8Array(chunk.value));
      },
      async cancel() {
        await output.return?.();
      },
    });
    this.connection = new ClientApp()
      .onNotification('session/update', ({ params }) => {
        handlers.update(params);
      })
      .onRequest('session/request_permission', ({ params }) => handlers.permission(params))
      .onRequest('elicitation/create', ({ params }) => handlers.elicitation(params))
      .connect(ndJsonStream(Writable.toWeb(this.child.stdin), readable));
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

  initialize(signal?: AbortSignal): Promise<InitializeResponse> {
    return this.connection.agent.request(
      'initialize',
      {
        protocolVersion: 1,
        clientInfo: { name: 'droidex', version: '1.0.0' },
        clientCapabilities: {
          terminal: false,
          session: { compaction: {} },
          elicitation: { form: {} },
          _meta: { 'opencode/child-session-updates': true },
        },
      },
      signal ? { cancellationSignal: signal, stopWaitingOnCancel: true } : undefined,
    );
  }

  async authenticate(
    methods: InitializeResponse['authMethods'],
    signal?: AbortSignal,
  ): Promise<void> {
    const method = methods?.find((value) => value.id === 'opencode-login');
    if (!method)
      throw new Error(
        'OpenCode authentication is unavailable. Run opencode auth login, then retry.',
      );
    await this.connection.agent.request(
      'authenticate',
      { methodId: method.id },
      signal ? { cancellationSignal: signal, stopWaitingOnCancel: true } : undefined,
    );
  }

  async diagnostic(error: unknown): Promise<Error> {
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
