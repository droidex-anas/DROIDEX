import { query, type McpServerStatus as ClaudeMcpServer } from '@anthropic-ai/claude-agent-sdk';
import type { McpServerStatus } from '@droidex/protocol';

import { childEnv } from '../../childEnv.js';
import {
  addressOf,
  estimateTokens,
  readSettled,
  type HarnessMcp,
  type ListedMcpServer,
} from '../mcpListing.js';
import { resolveClaudePath } from './claudeExecutable.js';
import { idlePrompt } from './ClaudeProvider.js';

const STATUS: Record<ClaudeMcpServer['status'], McpServerStatus> = {
  connected: 'connected',
  failed: 'failed',
  'needs-auth': 'disconnected',
  pending: 'connecting',
  disabled: 'disabled',
};

const ORIGINS: Record<string, string> = {
  user: '~/.claude.json',
  local: '~/.claude.json, this project',
  project: '.mcp.json',
  managed: 'Your organization',
  claudeai: 'Claude account',
};

/** What Claude Code counts per server, which its SDK does not declare. */
interface McpUsage {
  mcpInstructions?: { serverName: string; tokens: number }[];
  mcpTools?: { serverName: string; tokens: number; isLoaded?: boolean }[];
}

export const claudeMcp: HarnessMcp = {
  list: listClaudeMcpServers,
  // The tools reach the model as a list of names.
  sentAtStart: ({ name, tools = [] }, about) =>
    tools.map((tool) => `mcp__${name}__${tool.name}\n`).join('') + about,
  takesShared: true,
};

/** The servers a Claude chat in this folder starts with, from a Claude that is never prompted. */
async function listClaudeMcpServers(
  cwd: string,
  signal: AbortSignal,
): Promise<ListedMcpServer[] | undefined> {
  const executable = resolveClaudePath();
  if (!executable) return undefined;
  const abort = new AbortController();
  const stop = () => {
    abort.abort();
  };
  signal.addEventListener('abort', stop);
  try {
    const claude = query({
      prompt: idlePrompt(abort.signal),
      options: {
        abortController: abort,
        cwd,
        pathToClaudeCodeExecutable: executable,
        persistSession: false,
        env: childEnv(),
        settingSources: ['user', 'project', 'local'],
        settings: { disableAllHooks: true },
      },
    });
    await claude.initializationResult();
    const servers = await readSettled(
      () => claude.mcpServerStatus(),
      (listed) => listed.every(({ status }) => status !== 'pending'),
      signal,
    );
    const usage = (await claude.getContextUsage()) as McpUsage;
    return servers.map((server) => listedServer(server, usage));
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

function listedServer(server: ClaudeMcpServer, usage: McpUsage): ListedMcpServer {
  const { name, status, scope = '', config, tools = [], error } = server;
  const [, plugin, pluginServer] = /^plugin:([^:]+):(.+)$/.exec(name) ?? [];
  const url = addressOf(config && 'url' in config ? config.url : undefined);
  const toolPrefix = name.replaceAll(/[^\w-]/g, '_');
  const count = (rows: { serverName: string; tokens: number }[] = []) =>
    rows
      .filter(({ serverName }) => serverName === name || serverName === toolPrefix)
      .reduce((total, { tokens }) => total + tokens, 0);
  // Claude counts the instructions and the tools it loads at once. The other
  // tools reach the model as a list of names, which it does not count by server.
  const names = tools.map((tool) => `mcp__${toolPrefix}__${tool.name}\n`).join('');
  return {
    name,
    // A plugin's only server is often just called mcp.
    label: plugin
      ? pluginServer === 'mcp'
        ? plugin
        : pluginServer
      : name.replace(/^claude\.ai /, ''),
    status: STATUS[status],
    origin: plugin ? `${plugin} plugin` : (ORIGINS[scope] ?? 'Claude Code'),
    ...(config?.type === 'http' || config?.type === 'sse' ? { serverType: config.type } : {}),
    ...(url ? { url } : {}),
    ...(error ? { error } : {}),
    ...(status === 'needs-auth' ? { requiresAuth: true } : {}),
    ...(status === 'connected'
      ? {
          tools: tools.map((tool) => ({
            name: tool.name,
            ...(tool.description ? { description: tool.description } : {}),
          })),
          startTokens:
            count(usage.mcpInstructions) +
            count(usage.mcpTools?.filter(({ isLoaded }) => isLoaded)) +
            estimateTokens(names),
        }
      : {}),
  };
}
