import { randomBytes } from 'node:crypto';
import type { McpServerConfig, SdkMcpServer } from '@factory/droid-sdk/node';
import type { AgentCapabilities, McpServer } from '@agentclientprotocol/sdk/unstable';
import { BOT_MCP_SERVER_NAME } from '../../bot/botMcpServer.js';
import { PROJECT_MCP_SERVER_NAME } from '../../projects/projectMcpPolicy.js';

const ROLE_SERVERS = new Set([PROJECT_MCP_SERVER_NAME, BOT_MCP_SERVER_NAME]);

export interface StartedAcpMcp {
  servers: McpServer[];
  ownedServerAliases: ReadonlyMap<string, string>;
  /** DROIDEX's own servers among them, by name. */
  owned: string[];
  /** The servers the chat opened without, because the harness cannot take them. */
  missing: string[];
}

interface StartAcpMcpOptions {
  label: string;
  configs: McpServerConfig[];
  servers: SdkMcpServer[];
  checkCapabilities?: boolean;
  /** The harness connects to servers by URL and starts none from a command. */
  urlOnly?: boolean;
  capabilities?: AgentCapabilities['mcpCapabilities'];
  ownedServerNames?: readonly string[];
  aliasOwned?: boolean;
}

export async function startAcpMcp(options: StartAcpMcpOptions): Promise<StartedAcpMcp> {
  const ownedNames = new Set(options.ownedServerNames ?? []);
  const entries = options.configs.map((config) => ({ config, owned: ownedNames.has(config.name) }));
  const names = new Set<string>();
  const missing: string[] = [];
  for (const server of options.servers)
    try {
      entries.push({ config: await server.start(), owned: true });
    } catch (error) {
      if (ROLE_SERVERS.has(server.name)) throw error;
      console.warn(`${options.label} opened without ${server.name}:`, error);
      missing.push(server.name);
    }
  // A server the harness cannot take never stops an ordinary chat, which opens
  // without it and says so. A Project or Bot chat has no job without its own.
  const usable = entries.filter(({ config, owned }) => {
    const problem = names.has(config.name)
      ? `Duplicate ${options.label} MCP server: ${config.name}`
      : unsupportedTransport(options, config);
    if (problem && owned && ROLE_SERVERS.has(config.name)) throw new Error(problem);
    if (problem) {
      console.warn(problem);
      missing.push(config.name);
      return false;
    }
    names.add(config.name);
    return true;
  });
  const ownedServerAliases = new Map<string, string>();
  return {
    missing,
    owned: usable.filter(({ owned }) => owned).map(({ config }) => config.name),
    ownedServerAliases,
    servers: usable.map(({ config, owned }) => {
      const alias = Boolean(options.aliasOwned && owned);
      const name = alias ? `${config.name}-${randomBytes(6).toString('hex')}` : config.name;
      if (alias) ownedServerAliases.set(name, config.name);
      return 'command' in config
        ? {
            name,
            command: config.command,
            args: config.args,
            env: Object.entries(config.env).map(([envName, value]) => ({
              name: envName,
              value,
            })),
          }
        : {
            name,
            type: config.type,
            url: config.url,
            headers: config.headers,
          };
    }),
  };
}

function unsupportedTransport(
  options: StartAcpMcpOptions,
  config: McpServerConfig,
): string | undefined {
  if (options.urlOnly && 'command' in config)
    return `${options.label} does not start MCP servers from a command: ${config.name}`;
  if (!options.checkCapabilities || 'command' in config) return undefined;
  if (config.type === 'http' && options.capabilities?.http !== true)
    return `${options.label} does not support HTTP MCP server: ${config.name}`;
  if (config.type === 'sse' && options.capabilities?.sse !== true)
    return `${options.label} does not support SSE MCP server: ${config.name}`;
  return undefined;
}
