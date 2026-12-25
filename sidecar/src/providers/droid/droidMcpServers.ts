import type { FactorySession } from '../../DroidRuntime.js';
import { objectValue } from '../../values.js';
import {
  definitionsOf,
  readSettled,
  type HarnessMcp,
  type ListedMcpServer,
} from '../mcpListing.js';

const TOOLS_LIMIT_MS = 1_500;

const DROID_ORIGINS: Partial<Record<string, string>> = {
  org: 'Your organization',
  user: '~/.factory/mcp.json',
  project: '.factory/mcp.json',
  folder: '.factory/mcp.json',
  builtin: 'Built into Droid',
  dynamic: 'Droid plugin',
};

export type OpenDroid = (cwd?: string) => Promise<FactorySession>;

export const droidMcp = (open: OpenDroid): HarnessMcp => ({
  list: (cwd, signal) => listDroidMcpServers(open, cwd, signal),
  sentAtStart: ({ name, tools = [] }) => tools.map((tool) => `${name}__${tool.name}\n`).join(''),
  takesShared: true,
});

/** The servers a Droid chat in this folder starts with, from a session that is never prompted. */
async function listDroidMcpServers(
  open: OpenDroid,
  cwd: string,
  signal: AbortSignal,
): Promise<ListedMcpServer[]> {
  const session = await open(cwd);
  try {
    const { servers, summary } = await readSettled(
      () => session.listMcpServers(),
      (listed) => listed.summary.connecting === 0,
      signal,
    );
    // A server can count as connected a moment before its tools are listed.
    const { tools } = await readSettled(
      () => session.listMcpTools(),
      (listed) => summary.connected === 0 || listed.tools.length > 0,
      signal,
      TOOLS_LIMIT_MS,
    );
    const breakdown = await session.getContextBreakdown().catch(() => undefined);
    const counted: unknown = objectValue(breakdown)?.mcpServers;
    const counts = new Map(
      (Array.isArray(counted) ? counted : []).map((row: unknown) => {
        const { name, tokens } = objectValue(row) ?? {};
        return [name, typeof tokens === 'number' ? tokens : undefined];
      }),
    );
    return servers.map((server) => {
      const startTokens = counts.get(server.name);
      const own = tools.filter(({ serverName }) => serverName === server.name);
      return {
        name: server.name,
        status: server.status,
        origin: DROID_ORIGINS[server.source] ?? 'Droid',
        serverType: server.serverType,
        ...(server.error ? { error: server.error } : {}),
        ...(server.requiresAuth ? { requiresAuth: true } : {}),
        tools: own.map(({ name, description }) => ({
          name,
          ...(description ? { description } : {}),
        })),
        definitions: definitionsOf(own),
        ...(startTokens === undefined ? {} : { startTokens, measured: true }),
      };
    });
  } finally {
    await session.close().catch(() => undefined);
  }
}
