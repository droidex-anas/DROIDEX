import type { McpServerConfig, SdkMcpServer } from '@factory/droid-sdk';
import type { AgentCapabilities, McpServer } from '@agentclientprotocol/sdk/unstable';

export async function startOpenCodeMcp(
  configs: McpServerConfig[],
  servers: SdkMcpServer[],
  capabilities: AgentCapabilities['mcpCapabilities'] | undefined,
): Promise<McpServer[]> {
  const all = [...configs];
  for (const server of servers) all.push(await server.start());
  const names = new Set<string>();
  for (const config of all) {
    if (names.has(config.name)) throw new Error(`Duplicate OpenCode MCP server: ${config.name}`);
    if (!('command' in config) && config.type === 'http' && capabilities?.http !== true)
      throw new Error(`OpenCode does not support HTTP MCP server: ${config.name}`);
    if (!('command' in config) && config.type === 'sse' && capabilities?.sse !== true)
      throw new Error(`OpenCode does not support SSE MCP server: ${config.name}`);
    names.add(config.name);
  }
  return all.map((config) =>
    'command' in config
      ? {
          name: config.name,
          command: config.command,
          args: config.args,
          env: Object.entries(config.env).map(([name, value]) => ({ name, value })),
        }
      : {
          name: config.name,
          type: config.type,
          url: config.url,
          headers: config.headers,
        },
  );
}
