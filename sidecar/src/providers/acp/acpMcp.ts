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
  dropUnsupportedOwned?: boolean;
}

export async function startAcpMcp(options: StartAcpMcpOptions): Promise<StartedAcpMcp> {
  const ownedNames = new Set(options.ownedServerNames ?? []);
  const unsupported = (config: McpServerConfig) =>
    !('command' in config) &&
    ((config.type === 'http' && options.capabilities?.http !== true) ||
      (config.type === 'sse' && options.capabilities?.sse !== true));
  const entries = options.configs
    .map((config) => ({ config, owned: ownedNames.has(config.name) }))
    .filter(({ config, owned }) => !(options.dropUnsupportedOwned && owned && unsupported(config)));
  for (const server of options.servers) {
    const config = await server.start();
    if (!(options.dropUnsupportedOwned && unsupported(config)))
      entries.push({ config, owned: true });
  }
  const names = new Set<string>();
  for (const { config } of entries) {
    if (names.has(config.name))
      throw new Error(`Duplicate ${options.label} MCP server: ${config.name}`);
    if (options.checkCapabilities && !('command' in config)) {
      if (config.type === 'http' && options.capabilities?.http !== true)
        throw new Error(`${options.label} does not support HTTP MCP server: ${config.name}`);
      if (config.type === 'sse' && options.capabilities?.sse !== true)
        throw new Error(`${options.label} does not support SSE MCP server: ${config.name}`);
    }
    names.add(config.name);
  }
  const ownedServerAliases = new Map<string, string>();
  return {
    ownedServerAliases,
    servers: entries.map(({ config, owned }) => {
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
