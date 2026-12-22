import type { DroidTool, SdkMcpServer } from '@factory/droid-sdk/node';
import { LOAD_TOOLS, MCP_SERVER_DESCRIPTIONS } from './deferredTools.js';
import { RawArgsMcpServer, safeTool } from './mcpToolUtils.js';

/**
 * A server for a harness that cannot defer tools itself. It lists one small tool
 * until the model calls it, then the real ones under their own names, so nothing
 * that reads a tool's name has to know they were loaded late.
 */
export class OnDemandMcpServer extends RawArgsMcpServer {
  private listed: readonly DroidTool[];

  constructor(server: SdkMcpServer) {
    // The SDK's tools throw on a bad argument; here that has to be an answer.
    const tools = server.tools.map((entry) => ({ ...entry, handler: safeTool(entry.handler) }));
    super(
      { name: server.name, version: server.version, tools },
      (toolName) => `${toolName} is not listed. ${LOAD_TOOLS} lists this server's tools.`,
    );
    this.listed = [
      {
        name: LOAD_TOOLS,
        description: `Loads these tools, ready for your next step. ${MCP_SERVER_DESCRIPTIONS.get(server.name) ?? ''}`,
        inputSchema: {},
        handler: () => {
          this.listed = tools;
          return Promise.resolve(`Loaded: ${tools.map(({ name }) => name).join(', ')}`);
        },
      },
    ];
  }

  protected override listTools() {
    return this.listed;
  }
}
