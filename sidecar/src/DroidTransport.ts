import {
  ProcessTransport,
  resolveExecCoreDeps,
  type DroidClientTransport,
  type JsonRpcMessage,
} from '@factory/droid-sdk/node';
import type { ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { applyBackgroundPriority, backgroundInvocation } from './processes/subprocessPriority.js';

const PERMISSION_OPTION_ALIASES: Record<string, string> = {
  proceed_always_file: 'proceed_always',
  proceed_always_server: 'proceed_always',
  proceed_always_tools: 'proceed_always',
};

export type ConnectableDroidTransport = DroidClientTransport & {
  connect(): Promise<void>;
  readonly processId: number | undefined;
};

type DroidTransportOptions = NonNullable<ConstructorParameters<typeof ProcessTransport>[0]>;

export function createDroidTransport(options: DroidTransportOptions): ConnectableDroidTransport {
  const { cwd: rawCwd, droidExecPath, onSpawned, ...restOptions } = options;
  // Normalize `~` / `~/` once before preflight and SDK spawn so relative
  // `droidExecPath` targets resolve against the same working directory.
  const cwd = rawCwd !== undefined ? expandTildeCwd(rawCwd) : undefined;
  const env = options.env && exactEnv(options.env);
  const effectiveEnv = options.trustedEnv
    ? { ...(options.env ?? process.env), ...options.trustedEnv }
    : options.env;
  const baseDeps = resolveExecCoreDeps(options.observability);
  const resolved = droidExecPath
    ? { execPath: droidExecPath, prefixArgs: [] as string[] }
    : baseDeps.commandResolver.resolveDroidCommand(options.isDevelopment ?? false);
  const wrapped = backgroundInvocation(resolved.execPath, resolved.prefixArgs, {
    cwd,
    env: effectiveEnv,
  });
  const useWrapped = wrapped.command !== resolved.execPath;
  const transport = new ProcessTransport(
    {
      ...restOptions,
      ...(cwd !== undefined ? { cwd } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(!useWrapped && droidExecPath !== undefined ? { droidExecPath } : {}),
      onSpawned: (child) => {
        applyBackgroundPriority(child);
        onSpawned?.(child);
      },
    },
    useWrapped
      ? {
          ...baseDeps,
          commandResolver: {
            resolveDroidCommand: () => ({
              execPath: wrapped.command,
              prefixArgs: [...wrapped.args],
            }),
          },
        }
      : undefined,
  );
  return wrapDroidTransport(transport);
}

function expandTildeCwd(cwd: string): string {
  if (cwd === '~') return homedir();
  if (cwd.startsWith('~/') || cwd.startsWith('~\\')) return join(homedir(), cwd.slice(2));
  return cwd;
}

// ProcessTransport spawns with { ...process.env, ...env }, so a variable left out
// of env still reaches Droid and every shell its agent runs: the app's profile
// path there let an agent's perf run reap all live sessions. spawn drops
// undefined values, which is the only way to remove one through the SDK.
function exactEnv(env: Record<string, string>): Record<string, string> {
  const exact: Record<string, string | undefined> = { ...env };
  for (const key of Object.keys(process.env)) {
    if (!Object.hasOwn(env, key)) exact[key] = undefined;
  }
  return exact as Record<string, string>;
}

export function wrapDroidTransport(inner: DroidClientTransport): ConnectableDroidTransport {
  return new PermissionNormalizingTransport(inner);
}

export function normalizeDroidTransportMessage<const Message extends JsonRpcMessage>(
  message: Message,
): Message {
  const record = message as unknown as Record<string, unknown>;
  const method = record.method;
  if (method !== 'droid.request_permission' && method !== 'daemon.request_permission')
    return message;

  const params = record.params;
  if (!isRecord(params)) return message;

  const options = normalizePermissionOptions(params.options);
  if (options === params.options) return message;
  return { ...record, params: { ...params, options } } as Message;
}

function normalizePermissionOptions(options: unknown): unknown {
  if (!Array.isArray(options)) return options;
  const normalized = options.map((option: unknown) => {
    if (!isRecord(option) || typeof option.value !== 'string') return option;
    const value = PERMISSION_OPTION_ALIASES[option.value];
    return value ? { ...option, value } : option;
  });
  return normalized.some((option, index) => option !== options[index]) ? normalized : options;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

class PermissionNormalizingTransport implements ConnectableDroidTransport {
  private childProcess: ChildProcess | undefined;
  private readonly errorListeners: ((error: Error) => void)[] = [];

  constructor(private readonly inner: DroidClientTransport) {}

  get isConnected(): boolean {
    return this.inner.isConnected;
  }

  // The SDK clears its reference before close finishes; retain the actual
  // child so a failed close cannot erase its still-live process identity.
  get processId(): number | undefined {
    const managed = (this.inner as Partial<ProcessTransport>).getManagedProcess?.();
    this.childProcess ??= managed?.childProcess ?? undefined;
    const child = this.childProcess;
    return child?.exitCode === null && child.signalCode === null ? child.pid : undefined;
  }

  connect(): Promise<void> {
    this.childProcess = undefined;
    const connectable = this.inner as { connect?: () => Promise<void> };
    return connectable.connect?.() ?? Promise.resolve();
  }

  send(message: JsonRpcMessage): Promise<void> {
    return this.inner.send(message);
  }

  onMessage(callback: (message: JsonRpcMessage) => void): void {
    this.inner.onMessage((message) => {
      callback(normalizeDroidTransportMessage(message));
    });
  }

  // The SDK keeps a single error handler, which its client takes; the session
  // also needs to hear that its process is gone.
  onError(callback: (error: Error) => void): void {
    if (this.errorListeners.push(callback) > 1) return;
    this.inner.onError((error) => {
      for (const listener of this.errorListeners) listener(error);
    });
  }

  close(): Promise<void> {
    return this.inner.close();
  }
}
