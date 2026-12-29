import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { objectValue } from '../values.js';
import { addressOf, homeRelative, type ListedMcpServer } from './mcpListing.js';

export function readConfig(
  file: string,
  parse: (text: string) => unknown = JSON.parse,
): Record<string, unknown> {
  try {
    const text = readFileSync(file, 'utf8');
    // Antigravity makes its file empty and leaves it so until a server is added.
    if (!text.trim()) return {};
    const config = objectValue(parse(text));
    if (config) return config;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
  }
  // Parser messages may include a line of credentials.
  throw new Error(`Could not read ${homeRelative(file)}.`);
}

export function projectFolders(cwd: string): string[] {
  const dirs: string[] = [];
  for (let dir = resolve(cwd); dir !== homedir() && dirname(dir) !== dir; dir = dirname(dir))
    dirs.unshift(dir);
  return dirs;
}

/** Compare complete transports privately. A hostname, redacted URL or label alone is ambiguous. */
export function configuredServer(
  name: string,
  value: unknown,
  origin: string,
  project?: string,
): ListedMcpServer {
  const row = { name, origin, project };
  const config = objectValue(value);
  const status = config?.disabled === true || config?.enabled === false ? 'disabled' : 'unchecked';
  const url = addressOf(typeof config?.url === 'string' ? config.url : undefined);
  const command = config && commandOf(config);
  if (!config || (config.url !== undefined ? !url : !command))
    return {
      ...row,
      status: 'failed',
      error: 'Expected a command or an HTTP or HTTPS address.',
      fixed: 'Check the server configuration.',
    };
  const serverType = url ? remoteType(config.type) : 'stdio';
  const options = Object.keys(config)
    .filter((key) => !['enabled', 'disabled', 'type', 'command', 'args'].includes(key))
    .sort()
    .map((key) => [key, config[key]]);
  const connection = createHash('sha256')
    .update(JSON.stringify([serverType, command, options]))
    .digest('hex');
  return { ...row, serverType, status, url, connection };
}

function remoteType(type: unknown) {
  return type === 'sse' ? 'sse' : 'http';
}

function commandOf({ command, args = [] }: Record<string, unknown>): string[] | undefined {
  const strings = (values: unknown): values is string[] =>
    Array.isArray(values) && values.every((item) => typeof item === 'string');
  if (strings(command) && command[0]) return command;
  if (typeof command === 'string' && command && strings(args)) return [command, ...args];
  return undefined;
}
