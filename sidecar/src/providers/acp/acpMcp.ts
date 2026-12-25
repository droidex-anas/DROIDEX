import { randomBytes } from 'node:crypto';
import type { McpServerConfig, SdkMcpServer } from '@factory/droid-sdk/node';
import type { AgentCapabilities, McpServer } from '@agentclientprotocol/sdk/unstable';

export interface StartedAcpMcp {
  servers: McpServer[];
  ownedServerAliases: ReadonlyMap<string, string>;
}

interface StartAcpMcpOptions {
  label: string;
  configs: McpServerConfig[];
  servers: SdkMcpServer[];
  checkCapabilities?: boolean;
  capabilities?: AgentCapabilities['mcpCapabilities'];
  ownedServerNames?: readonly string[];
  aliasOwned?: boolean;
}

export async function startAcpMcp(options: StartAcpMcpOptions): Promise<StartedAcpMcp> {
  const ownedNames = new Set(options.ownedServerNames ?? []);
  const entries = options.configs.map((config) => ({ config, owned: ownedNames.has(config.name) }));
  for (const server of options.servers) entries.push({ config: await server.start(), owned: true });
  const names = new Set<string>();
  // A server the user configured is skipped when the harness cannot take it, so
  // it never stops the chat. DROIDEX's own must all be there.
  const usable = entries.filter(({ config, owned }) => {
    const problem = names.has(config.name)
      ? `Duplicate ${options.label} MCP server: ${config.name}`
      : unsupportedTransport(options, config);
    if (problem && owned) throw new Error(problem);
    if (problem) {
      console.warn(problem);
      return false;
    }
    names.add(config.name);
    return true;
  });
  const ownedServerAliases = new Map<string, string>();
  return {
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
  if (!options.checkCapabilities || 'command' in config) return undefined;
  if (config.type === 'http' && options.capabilities?.http !== true)
    return `${options.label} does not support HTTP MCP server: ${config.name}`;
  if (config.type === 'sse' && options.capabilities?.sse !== true)
    return `${options.label} does not support SSE MCP server: ${config.name}`;
  return undefined;
}
