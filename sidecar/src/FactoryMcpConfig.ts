import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { McpServerConfigSchema, type McpServerConfig } from '@factory/droid-sdk';
import { z } from 'zod';

import { normalizeMcpServerName } from './automations/permissionPolicy.js';
import { MCP_SERVER_DESCRIPTIONS } from './deferredTools.js';
import { errMsg } from './errors.js';

const CommonConfigSchema = z.object({
  disabled: z.boolean().optional().default(false),
});

const FactoryServerConfigSchema = CommonConfigSchema.extend({
  type: z.enum(['http', 'sse', 'stdio']).optional(),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  url: z
    .string()
    .url()
    .regex(/^https?:\/\//i, 'Use an HTTP or HTTPS URL.')
    .optional(),
  headers: z.record(z.string()).optional(),
}).passthrough();

const FactoryConfigSchema = z
  .object({ mcpServers: z.record(z.unknown()).default({}) })
  .passthrough();

type FactoryServerConfig = z.infer<typeof FactoryServerConfigSchema>;

/** A server DROIDEX adds to a chat from Droid's settings, and the file that defines it. */
interface FactoryMcpServer {
  config: McpServerConfig;
  project?: string;
  path: string;
}

/** A file or an entry a chat goes without, because one broken server must not stop it. */
interface FactoryMcpProblem {
  /** Absent when the whole file is unreadable. */
  name?: string;
  path: string;
  message: string;
}

// Droid CLI reads `.factory/mcp.json` from every ancestor of the working
// directory, nearer folders overriding farther ones, then the user's own.
function projectConfigDirs(cwd: string): string[] {
  const dirs: string[] = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    dirs.unshift(dir);
    if (path.dirname(dir) === dir) return dirs;
  }
}

// Without a workspace there is no project scope: a throwaway session must not
// inherit whatever .factory/mcp.json lies above the temp directory.
export function readFactoryMcpServers(
  cwd: string | undefined,
  userHome = homedir(),
): { servers: FactoryMcpServer[]; problems: FactoryMcpProblem[] } {
  const problems: FactoryMcpProblem[] = [];
  const effective = new Map<string, { config: FactoryServerConfig; path: string }>();
  const userFile = path.join(userHome, '.factory', 'mcp.json');
  const files = (cwd ? projectConfigDirs(cwd) : [])
    .map((dir) => path.join(dir, '.factory', 'mcp.json'))
    .filter((file) => file !== userFile);
  files.push(userFile);
  for (const file of files) {
    for (const [name, config] of readConfig(file, problems)) {
      const inherited = file === userFile ? effective.get(name) : undefined;
      effective.set(
        name,
        inherited && !hasConnection(config)
          ? { ...inherited, config: { ...inherited.config, ...config } }
          : { config, path: file },
      );
    }
  }

  const servers: FactoryMcpServer[] = [];
  for (const [name, { config, path: file }] of effective) {
    if (config.disabled) continue;
    try {
      servers.push({
        config: toRuntimeConfig(name, config),
        path: file,
        ...(file === userFile ? {} : { project: path.dirname(path.dirname(file)) }),
      });
    } catch (error) {
      problems.push({ name, path: file, message: errMsg(error) });
    }
  }
  return { servers, problems };
}

/** The servers of Droid's settings a chat can use. The broken ones are left out. */
export function loadFactoryMcpServers(
  cwd: string | undefined,
  userHome = homedir(),
): McpServerConfig[] {
  const { servers, problems } = readFactoryMcpServers(cwd, userHome);
  for (const { name, path: file, message } of problems)
    console.warn(`Skipped ${name ? `MCP server "${name}" in ` : ''}${file}: ${message}`);
  return servers.map(({ config }) => config);
}

function readConfig(
  file: string,
  problems: FactoryMcpProblem[],
): (readonly [string, FactoryServerConfig])[] {
  let entries: Record<string, unknown>;
  try {
    entries = FactoryConfigSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).mcpServers;
  } catch (error) {
    // The parser's own message can repeat a line of the file, and a line can hold a key.
    const message = error instanceof SyntaxError ? 'It is not valid JSON.' : errMsg(error);
    if (!isMissingFile(error)) problems.push({ path: file, message });
    return [];
  }
  return Object.entries(entries).flatMap(([name, entry]) => {
    const parsed = FactoryServerConfigSchema.safeParse(entry);
    if (parsed.success) return [[name, parsed.data] as const];
    const [issue] = parsed.error.issues;
    problems.push({ name, path: file, message: `${issue.path.join('.')}: ${issue.message}` });
    return [];
  });
}

function toRuntimeConfig(name: string, config: FactoryServerConfig): McpServerConfig {
  if (MCP_SERVER_DESCRIPTIONS.has(normalizeMcpServerName(name)))
    throw new Error('DROIDEX uses this name for its own server. Rename yours.');
  if (config.command !== undefined) {
    return McpServerConfigSchema.parse({
      name,
      command: config.command,
      args: config.args ?? [],
      env: config.env ?? {},
    });
  }

  if (config.url !== undefined && (config.type === 'http' || config.type === 'sse')) {
    return McpServerConfigSchema.parse({
      name,
      type: config.type,
      url: config.url,
      headers: Object.entries(config.headers ?? {}).map(([headerName, value]) => ({
        name: headerName,
        value,
      })),
    });
  }

  throw new Error('It must define a command or an HTTP/SSE URL.');
}

function hasConnection(config: FactoryServerConfig): boolean {
  return config.command !== undefined || config.url !== undefined;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
