import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { McpServerStatus } from '@droidex/protocol';

import { childEnv } from '../../childEnv.js';
import { isExecutable } from '../../Environment.js';
import { objectValue } from '../../values.js';
import {
  addressOf,
  homeRelative,
  readSettled,
  type HarnessMcp,
  type ListedMcpServer,
} from '../mcpListing.js';
import { openCodeExecutableCandidates, wrapOpenCodeInvocation } from './opencodeExecutable.js';
import { execOpenCode } from './OpenCodeProvider.js';

const STATUS: Record<string, McpServerStatus> = {
  connected: 'connected',
  pending: 'connecting',
  disabled: 'disabled',
  failed: 'failed',
  needs_auth: 'disconnected',
};

export const openCodeMcp: HarnessMcp = {
  list: listOpenCodeMcpServers,
  sentAtStart: ({ definitions = '' }, about) => definitions + about,
  takesShared: true,
  note: 'OpenCode sends every tool in full and does not say how large they are, so these add the most.',
};

/**
 * The servers OpenCode's config defines for this folder. Version 2 also says how
 * each connected. Neither lists a server's tools, so what they cost stays unknown.
 */
async function listOpenCodeMcpServers(
  cwd: string,
  signal: AbortSignal,
): Promise<ListedMcpServer[] | undefined> {
  const candidates = openCodeExecutableCandidates().filter(isExecutable);
  if (candidates.length === 0) return undefined;
  const options = { cwd, env: childEnv(), signal, timeout: 20_000 };
  const { executable, version } = await firstThatRuns(candidates, options);
  const isV1 = /^[01]\./.test(version.replace(/^\D+/, ''));
  const { stdout } = await execOpenCode(
    executable,
    ['debug', 'config', ...(isV1 ? [] : ['--standalone'])],
    options,
  );
  const servers = configuredServers(JSON.parse(stdout));
  if (isV1 || servers.length === 0) return servers;
  const states = await connectionStates(executable, cwd, signal).catch(() => undefined);
  return servers.map((server) => ({ ...server, ...states?.get(server.name) }));
}

// A launcher left behind by a removed install must not hide the one that works,
// just as it does not stop a chat.
async function firstThatRuns(
  candidates: readonly string[],
  options: Parameters<typeof execOpenCode>[2],
): Promise<{ executable: string; version: string }> {
  let failure: unknown;
  for (const executable of candidates) {
    try {
      const { stdout } = await execOpenCode(executable, ['--version'], options);
      return { executable, version: stdout };
    } catch (error) {
      failure ??= error;
    }
  }
  throw failure;
}

/** Reads the merged config of version 1, or version 2's list of config files. */
function configuredServers(config: unknown): ListedMcpServer[] {
  const files: unknown[] = Array.isArray(config) ? config : [{ info: config }];
  const servers = new Map<string, ListedMcpServer>();
  for (const file of files) {
    const { path, info } = objectValue(file) ?? {};
    const mcp = objectValue(objectValue(info)?.mcp) ?? {};
    for (const [name, value] of Object.entries(objectValue(mcp.servers) ?? mcp)) {
      const server = objectValue(value);
      if (!server) continue;
      const url = addressOf(typeof server.url === 'string' ? server.url : undefined);
      servers.set(name, {
        name,
        status: server.enabled === false || server.disabled === true ? 'disabled' : 'unchecked',
        origin: typeof path === 'string' ? homeRelative(path) : 'OpenCode settings',
        serverType: url ? 'http' : 'stdio',
        ...(url ? { url } : {}),
      });
    }
  }
  return [...servers.values()];
}

// A private server on a free port, for as long as the question takes.
async function connectionStates(
  executable: string,
  cwd: string,
  signal: AbortSignal,
): Promise<Map<string, Pick<ListedMcpServer, 'status' | 'error' | 'requiresAuth'>>> {
  const password = randomUUID();
  const invocation = wrapOpenCodeInvocation(executable, ['serve', '--port', '0']);
  const server = spawn(invocation.execPath, invocation.execArgs, {
    cwd,
    env: { ...childEnv(), OPENCODE_SERVER_PASSWORD: password },
    signal,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  });
  try {
    const address = await new Promise<string>((resolve, reject) => {
      server.once('error', reject);
      server.once('exit', () => {
        reject(new Error('OpenCode ended before it listened.'));
      });
      createInterface({ input: server.stdout }).on('line', (line) => {
        const url = /listening on (http:\S+)/.exec(line)?.[1];
        if (url) resolve(url);
      });
    });
    const url = `${address}/api/mcp?location%5Bdirectory%5D=${encodeURIComponent(cwd)}`;
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
    const listed = await readSettled(
      async () => {
        const response = await fetch(url, { headers: { authorization }, signal });
        const { data } = (await response.json()) as {
          data?: { name: string; status: { status: string; error?: string } }[];
        };
        return data ?? [];
      },
      // It answers with an empty list until it has read the folder's config.
      (data) => data.length > 0 && data.every(({ status }) => status.status !== 'pending'),
      signal,
    );
    return new Map(
      listed.map(({ name, status: { status, error } }) => [
        name,
        {
          status: STATUS[status] ?? 'unchecked',
          ...(error ? { error } : {}),
          ...(status === 'needs_auth' ? { requiresAuth: true } : {}),
        },
      ]),
    );
  } finally {
    server.kill();
  }
}
