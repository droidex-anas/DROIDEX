// The `codex app-server` stdio transport: one JSON object per line, in
// JSON-RPC's envelope shapes but without its `jsonrpc` field. Owns the framing,
// request correlation and the lifetime of the one process it speaks to.
import type { McpServerConfig } from '@factory/droid-sdk';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { streamingInvocation } from '../../CliInstaller.js';
import { errMsg } from '../../errors.js';
import { CODEX_APPS_SERVER, codexServers } from './codexMcpServers.js';
import { mcpSwitches } from '../../mcpSwitches.js';
import { skillSwitches } from '../../skills/skillSwitches.js';
import {
  applyBackgroundPriority,
  backgroundInvocation,
} from '../../processes/subprocessPriority.js';
import { HARNESSES, OUTSIDE_CHATS_SERVER, OUTSIDE_SECRETS_SERVER } from '@droidex/protocol';
import { wrapCodexInvocation } from './codexExecutable.js';

// A line this long is a runaway payload rather than a message: fail the client
// instead of buffering until the sidecar runs out of memory. The bound has to
// clear a generated image, which Codex sends base64-encoded inside its
// completion item (a 1.4 MB photo arrives as a 1.8 MB line).
const MAX_LINE_BYTES = 64 * 1024 * 1024;
const METHOD_NOT_FOUND = -32601;
const HANDLER_FAILED = -32603;
// How long a closing process gets at each step before the next signal.
const EXIT_GRACE_MS = 500;
// Enough of the CLI's own diagnostics to explain why it exited.
const STDERR_TAIL_CHARS = 2_000;

export type JsonRpcId = number | string;
type RequestHandler = (params: unknown, id: JsonRpcId) => Promise<unknown>;

interface WireMessage {
  id?: JsonRpcId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

export class AppServerClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly notificationHandlers = new Map<string, (params: unknown) => void>();
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private closed?: (error: Error, cleanExit: boolean) => void;
  // Whether the process ended on its own terms rather than dying.
  private cleanExit = false;
  private unsupportedRequest?: (method: string, params: unknown) => void;
  private remainder = '';
  private diagnostics = '';
  private nextRequestId = 1;
  private failure?: Error;

  // The user's environment is inherited whole apart from the app's own private
  // variables: Codex reads its home, login and config from it, and a relocated
  // home would report the user as signed out.
  constructor(executable: string, cwd: string, extraEnv?: Readonly<Record<string, string>>) {
    const codex = wrapCodexInvocation(executable, [
      // Codex offers its plan tool only when asked; its updates feed the plan card.
      '-c',
      'tools.update_plan.enabled=true',
      ...HARNESSES.codex.cli.launchArgs,
    ]);
    const env = { ...codex.env, ...extraEnv };
    const invocation = streamingInvocation({ command: codex.execPath, args: codex.execArgs });
    const launch = backgroundInvocation(invocation.command, invocation.args, {
      cwd,
      env,
    });
    this.child = spawn(launch.command, launch.args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
    applyBackgroundPriority(this.child);
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.receive(chunk);
    });
    this.child.stderr.on('data', (chunk: string) => {
      this.diagnostics = (this.diagnostics + chunk).slice(-STDERR_TAIL_CHARS);
    });
    // The last line may arrive without its terminator; deliver it before the
    // exit that follows fails everything still pending.
    this.child.stdout.on('end', () => {
      this.receive('\n');
    });
    this.child.stdin.on('error', (error: Error) => {
      this.fail(error);
    });
    this.child.on('error', (error: Error) => {
      this.fail(error);
    });
    this.child.on('close', (code, signal) => {
      // Every pending request still has to reject, but a process that ended on
      // its own terms is not something the chat should record as a crash.
      this.cleanExit = !signal && (code ?? 0) === 0;
      this.fail(new Error(this.exitMessage(code, signal)));
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  isAlive(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  // Handlers are registered before `initialize` so a server request or
  // notification can never arrive before its dispatch entry exists.
  onNotification(method: string, handler: (params: unknown) => void): void {
    this.notificationHandlers.set(method, handler);
  }

  onRequest(method: string, handler: RequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  // Told about a request this build refuses, so the refusal can be reported
  // rather than leaving Codex to stop for a reason nobody can see.
  onUnsupportedRequest(listener: (method: string, params: unknown) => void): void {
    this.unsupportedRequest = listener;
  }

  // Called once when the process is gone, so a turn waiting on notifications
  // fails instead of hanging. Fires immediately if it is already gone.
  onClose(listener: (error: Error, cleanExit: boolean) => void): void {
    this.closed = listener;
    if (this.failure) this.settle(this.failure);
  }

  // `cancel` names the call that tells Codex to abandon this one.
  request<T>(
    method: string,
    params: unknown,
    cancel?: { method: string; signal: AbortSignal },
  ): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextRequestId++;
    cancel?.signal.addEventListener(
      'abort',
      () => {
        if (this.pending.has(id))
          void this.request(cancel.method, { requestId: id }).catch(() => undefined);
      },
      { once: true },
    );
    return new Promise<T>((resolve, reject) => {
      // Registered before the write, so a response cannot arrive unclaimed.
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  async close(): Promise<void> {
    this.fail(new Error('The Codex session was closed.'));
    if (!this.isAlive()) return;
    this.child.stdin.end();
    if (await this.exits()) return;
    this.child.kill('SIGTERM');
    if (await this.exits()) return;
    this.child.kill('SIGKILL');
    // Returning before the process is reaped would let a caller delete the
    // working directory out from under it.
    await this.exits();
  }

  private receive(chunk: string): void {
    this.remainder += chunk;
    let newline = this.remainder.indexOf('\n');
    while (newline >= 0) {
      const line = this.remainder.slice(0, newline).replace(/\r$/, '');
      this.remainder = this.remainder.slice(newline + 1);
      if (this.tooLong(line)) return;
      if (line) this.dispatch(line);
      newline = this.remainder.indexOf('\n');
    }
    this.tooLong(this.remainder);
  }

  // Applies to a complete line as well as to the unterminated tail: either way
  // it is a runaway payload, not a message.
  private tooLong(text: string): boolean {
    if (Buffer.byteLength(text) <= MAX_LINE_BYTES) return false;
    this.remainder = '';
    this.fail(new Error('Codex sent a line larger than 64 MiB; the session was ended.'));
    this.child.kill('SIGKILL');
    return true;
  }

  // Drained straight into the handlers: a queue between the process and the
  // transcript would drop streaming deltas the moment a turn outpaces it.
  private dispatch(line: string): void {
    const message = wireMessage(line);
    if (!message) {
      this.fail(new Error('Codex sent a line that is not a message; the session was ended.'));
      this.child.kill('SIGKILL');
      return;
    }
    if (message.method !== undefined && message.id !== undefined) {
      void this.serve(message.id, message.method, message.params);
      return;
    }
    if (message.method !== undefined) {
      // An unhandled notification is one of the many this adapter has no use
      // for; the handled set is the mapper's own list.
      this.notificationHandlers.get(message.method)?.(message.params);
      return;
    }
    if (typeof message.id !== 'number') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.error) pending.reject(new Error(message.error.message));
    else pending.resolve(message.result);
  }

  // Fails closed: a request this build does not implement is answered with
  // method-not-found, never with a grant.
  private async serve(id: JsonRpcId, method: string, params: unknown): Promise<void> {
    const handler = this.requestHandlers.get(method);
    if (!handler) {
      this.unsupportedRequest?.(method, params);
      this.write({ id, error: { code: METHOD_NOT_FOUND, message: `Unsupported: ${method}` } });
      return;
    }
    try {
      this.write({ id, result: await handler(params, id) });
    } catch (error) {
      this.write({ id, error: { code: HANDLER_FAILED, message: errMsg(error) } });
    }
  }

  private write(message: WireMessage): void {
    if (this.failure) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.settle(error);
  }

  private settle(error: Error): void {
    const listener = this.closed;
    this.closed = undefined;
    listener?.(error, this.cleanExit);
  }

  private exitMessage(code: number | null, signal: NodeJS.Signals | null): string {
    const ended = signal ? `was killed (${signal})` : `exited with code ${String(code ?? 0)}`;
    const diagnostics = this.diagnostics.trim();
    // The npm shim reports a broken install by throwing, which prints its source and stack too.
    const thrown = /^Error: (.+)$[^]*^Node\.js v/m.exec(diagnostics)?.[1];
    const detail = thrown ?? diagnostics;
    return detail ? `Codex ${ended}: ${detail}` : `Codex ${ended}.`;
  }

  private exits(): Promise<boolean> {
    return new Promise((resolve) => {
      if (!this.isAlive()) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => {
        resolve(false);
      }, EXIT_GRACE_MS);
      this.child.once('close', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }
}

// The three envelopes this protocol has: a request (a method and an id), a
// notification (a method and no id) and a response (an id and exactly one of
// result or error). Anything else — `null`, a bare number, `{}`, a lone id —
// is not a message, and reading protocol fields off one would either throw out
// of the stdout listener or settle a pending request with nothing.
function wireMessage(line: string): WireMessage | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const message = parsed as WireMessage;
  const identified = typeof message.id === 'string' || typeof message.id === 'number';
  if (typeof message.method === 'string')
    return 'id' in message && !identified ? undefined : message;
  if (!identified) return undefined;
  return 'result' in message !== 'error' in message ? message : undefined;
}

/** What DROIDEX reads from the config Codex applies in a folder. */
export interface CodexConfig {
  developer_instructions?: string | null;
  mcp_servers?: Record<string, unknown> | null;
  plugins?: Record<string, unknown> | null;
}

/**
 * The config Codex applies in this folder, every layer merged. Undefined when
 * it cannot parse it; it then refuses to open a thread there as well.
 */
export async function effectiveConfig(
  client: AppServerClient,
  cwd: string,
): Promise<CodexConfig | undefined> {
  try {
    return (await client.request<{ config: CodexConfig }>('config/read', { cwd })).config;
  } catch {
    return undefined;
  }
}

// Where a config layer came from: a file, a project's `.codex` folder, or
// neither (managed preferences and session flags have no folder).
interface ConfigLayer {
  name: { file?: string; dotCodexFolder?: string };
}

/**
 * The execution rule files Codex loads in this folder: every `.rules` file in
 * the `rules` folder beside each config layer. Throws when Codex does not list
 * its layers, so a caller that must see every rule cannot miss one.
 */
export async function executionRuleFiles(client: AppServerClient, cwd: string): Promise<string[]> {
  const { layers } = await client.request<{ layers?: ConfigLayer[] | null }>('config/read', {
    cwd,
    includeLayers: true,
  });
  if (!Array.isArray(layers)) throw new Error('Codex did not list the config it loads here.');
  const folders = layers.flatMap(({ name }) => {
    if (name.dotCodexFolder) return [name.dotCodexFolder];
    return name.file ? [dirname(name.file)] : [];
  });
  const files = await Promise.all(
    folders.map(async (folder) => {
      const rules = join(folder, 'rules');
      const names = await readdir(rules).catch((error: unknown) => {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return [];
        throw error;
      });
      return names.filter((name) => name.endsWith('.rules')).map((name) => join(rules, name));
    }),
  );
  return files.flat();
}

// A chat has its own secret and chat tools. The servers the user connected
// Codex in the terminal to come with the user's config, and through them a
// chat could pass as that terminal agent. A read-only chat loses every server
// the user configured, since DROIDEX's own tools reach it as dynamic tools.
// Every chat also loses the servers switched off for Codex in DROIDEX.
// Each is turned off only where Codex defines it: turning off a server it does
// not know leaves an entry with no transport, which fails the thread.
export function outsideServersOff(
  config: CodexConfig | undefined,
  everyServer = false,
  cwd?: string,
): { config: Record<string, unknown> } | Record<string, never> {
  const defined = config?.mcp_servers ?? {};
  const switchedOff = mcpSwitches.offFor('codex', cwd ? () => codexServers(cwd) : undefined);
  const names = everyServer
    ? Object.keys(defined)
    : [
        OUTSIDE_SECRETS_SERVER,
        OUTSIDE_CHATS_SERVER,
        ...switchedOff.flatMap(({ name, plugin }) => (plugin ? [] : [name])),
      ].filter((name) => name in defined);
  const overrides: Record<string, unknown> = Object.fromEntries(
    names.map((name) => [`mcp_servers.${name}.enabled`, false]),
  );
  const plugins: Record<string, { mcp_servers: Record<string, { enabled: false }> }> = {};
  for (const { name, plugin } of switchedOff) {
    if (!plugin || !(plugin in (config?.plugins ?? {}))) continue;
    plugins[plugin] ??= { mcp_servers: {} };
    plugins[plugin].mcp_servers[name] = { enabled: false };
  }
  if (Object.keys(plugins).length) overrides.plugins = plugins;
  // Codex adds the ChatGPT apps itself, as a feature rather than a configured server.
  if (switchedOff.some(({ name }) => name === CODEX_APPS_SERVER))
    overrides['features.apps'] = false;
  return Object.keys(overrides).length ? { config: overrides } : {};
}

/**
 * Config that adds the servers a chat is given. Codex merges it into its own, so a server
 * it already has under that name is left alone: two transports in one entry fail the thread.
 */
export function givenServers(
  config: CodexConfig | undefined,
  servers: readonly McpServerConfig[],
): Record<string, unknown> {
  const isFree = ({ name }: McpServerConfig) =>
    /^[\w-]+$/.test(name) && !Object.hasOwn(config?.mcp_servers ?? {}, name);
  return Object.fromEntries(
    servers.filter(isFree).map((server) => [
      `mcp_servers.${server.name}`,
      'url' in server
        ? {
            url: server.url,
            http_headers: Object.fromEntries(
              server.headers.map(({ name, value }) => [name, value]),
            ),
          }
        : { command: server.command, args: server.args, env: server.env },
    ]),
  );
}

/** Config that leaves out the skills switched off for Codex. The user's own disabled ones stay so. */
export function skillsOff(cwd: string | undefined): Record<string, unknown> {
  const names = skillSwitches.offFor('codex', cwd);
  return names.length ? { 'skills.config': names.map((name) => ({ name, enabled: false })) } : {};
}
