import { randomBytes } from 'node:crypto';
import type { McpServerConfig, SdkMcpServer } from '@factory/droid-sdk/node';
import type { AgentCapabilities, McpServer } from '@agentclientprotocol/sdk/unstable';

export interface StartedOpenCodeMcp {
  servers: McpServer[];
  ownedServerAliases: ReadonlyMap<string, string>;
}

export async function startOpenCodeMcp(
  configs: McpServerConfig[],
  servers: SdkMcpServer[],
  capabilities: AgentCapabilities['mcpCapabilities'] | undefined,
  ownedServerNames: readonly string[] = [],
): Promise<StartedOpenCodeMcp> {
  const ownedNames = new Set(ownedServerNames);
  const entries = configs.map((config) => ({ config, owned: ownedNames.has(config.name) }));
  for (const server of servers) entries.push({ config: await server.start(), owned: true });
  const names = new Set<string>();
  for (const { config } of entries) {
    if (names.has(config.name)) throw new Error(`Duplicate OpenCode MCP server: ${config.name}`);
    if (!('command' in config) && config.type === 'http' && capabilities?.http !== true)
      throw new Error(`OpenCode does not support HTTP MCP server: ${config.name}`);
    if (!('command' in config) && config.type === 'sse' && capabilities?.sse !== true)
      throw new Error(`OpenCode does not support SSE MCP server: ${config.name}`);
    names.add(config.name);
  }
  const ownedServerAliases = new Map<string, string>();
  return {
    ownedServerAliases,
    servers: entries.map(({ config, owned }) => {
      const name = owned ? `${config.name}-${randomBytes(6).toString('hex')}` : config.name;
      if (owned) ownedServerAliases.set(name, config.name);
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
