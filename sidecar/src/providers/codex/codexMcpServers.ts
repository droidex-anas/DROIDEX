import type { McpServerStatus } from '@droidex/protocol';

import { objectValue } from '../../values.js';
import {
  addressOf,
  estimateTokens,
  readSettled,
  sentAsLine,
  type HarnessMcp,
  type ListedMcpServer,
} from '../mcpListing.js';
import { CODEX_APPS_SERVER } from './appServer.js';
import { resolveCodexPath } from './codexExecutable.js';
import { withClient } from './CodexProvider.js';

interface CodexMcpServer {
  name: string;
  runtimeStatus?: string | null;
  pluginId?: string | null;
  httpUrl?: string | null;
  httpOrigin?: string | null;
  tools: Record<string, { description?: string } | undefined>;
  toolsError?: string | null;
  toolListMeta?: unknown;
}

const STATUS: Record<string, McpServerStatus> = {
  notStarted: 'connecting',
  starting: 'connecting',
  connected: 'connected',
  authenticationRequired: 'disconnected',
  failed: 'failed',
  cancelled: 'failed',
  disabled: 'disabled',
};

// Codex shortens each line of its server list to about this many characters.
const LINE_LIMIT = 250;

export const codexMcp: HarnessMcp = {
  list: listCodexMcpServers,
  sentAtStart: sentAsLine,
  takesShared: false,
  note: 'Codex does not count what a server says about itself, so these can add a little more.',
  // Codex fixes the tools DROIDEX gives a chat when the chat starts.
  ownNote: 'new chats only, even after a restart',
};

/** The servers a Codex chat in this folder starts with, from a thread that is never prompted. */
async function listCodexMcpServers(
  cwd: string,
  signal: AbortSignal,
): Promise<ListedMcpServer[] | undefined> {
  if (!resolveCodexPath()) return undefined;
  return withClient(
    signal,
    async (client) => {
      const { thread } = await client.request<{ thread: { id: string } }>('thread/start', {
        cwd,
        ephemeral: true,
      });
      const { data } = await readSettled(
        () =>
          client.request<{ data: CodexMcpServer[] }>('mcpServerStatus/list', {
            threadId: thread.id,
            detail: 'toolsAndAuthOnly',
          }),
        (listed) => listed.data.every((server) => statusOf(server) !== 'connecting'),
        signal,
      );
      return data.map(listedServer);
    },
    cwd,
  );
}

// A Codex that predates the live state still lists what it could read.
const statusOf = ({ runtimeStatus, toolsError }: CodexMcpServer): McpServerStatus =>
  (runtimeStatus ? STATUS[runtimeStatus] : undefined) ?? (toolsError ? 'failed' : 'connected');

function listedServer(server: CodexMcpServer): ListedMcpServer {
  const status = statusOf(server);
  const url = addressOf(server.httpUrl ?? server.httpOrigin ?? undefined);
  const isApps = server.name === CODEX_APPS_SERVER;
  const plugin = server.pluginId ?? undefined;
  let origin = '~/.codex settings';
  if (isApps) origin = 'ChatGPT account';
  else if (plugin) origin = `${plugin.split('@')[0]} plugin`;
  return {
    name: server.name,
    ...(isApps ? { label: 'ChatGPT apps' } : {}),
    status,
    origin,
    ...(plugin ? { plugin } : {}),
    ...(url ? { url, serverType: 'http' as const } : {}),
    ...(status === 'failed' && server.toolsError ? { error: server.toolsError } : {}),
    ...(status === 'disconnected' ? { requiresAuth: true } : {}),
    ...(status === 'connected'
      ? {
          tools: Object.entries(server.tools).map(([name, tool]) => ({
            name,
            ...(tool?.description ? { description: tool.description } : {}),
          })),
          startTokens: estimateTokens(
            isApps ? appLines(server.toolListMeta) : `- mcp__${server.name}\n`,
          ),
        }
      : {}),
  };
}

// The apps reach the model as one line each, with what the app is for.
function appLines(toolListMeta: unknown): string {
  const apps: unknown = objectValue(toolListMeta)?.['openai/apps'];
  if (!Array.isArray(apps)) return CODEX_APPS_SERVER;
  return apps
    .map((app: unknown) => {
      const { connectorName, connectorDescription } = objectValue(app) ?? {};
      const line = `- mcp__${CODEX_APPS_SERVER}__${String(connectorName)}: ${String(connectorDescription)}`;
      return `${line.slice(0, LINE_LIMIT)}\n`;
    })
    .join('');
}
