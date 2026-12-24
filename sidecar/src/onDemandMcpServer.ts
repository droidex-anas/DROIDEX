import type { ProviderKind } from '@droidex/protocol';
import type { DroidTool, SdkMcpServer } from '@factory/droid-sdk/node';
import { LOAD_TOOLS, MCP_SERVER_DESCRIPTIONS } from './deferredTools.js';
import { RawArgsMcpServer, safeTool } from './mcpToolUtils.js';

/** Whether a harness loads tool definitions only when a chat needs them. */
const DEFERS_TOOLS: Record<ProviderKind, boolean> = {
  claude: true,
  codex: true,
  devin: true,
  droid: true,
  opencode: false,
};

/** A server that adds next to nothing to a chat until its tools are used. */
export function lightMcpServer(kind: ProviderKind, server: SdkMcpServer): RawArgsMcpServer {
  return DEFERS_TOOLS[kind] ? describedMcpServer(server) : new OnDemandMcpServer(server);
}

/**
 * A server for a harness that defers tools itself. Until it loads them, the
 * model reads only the server's instructions. The Library's goes to every
 * harness this way: the memory header names its tools, so none may be hidden
 * behind a call to load them.
 */
export function describedMcpServer({ name, version, tools }: SdkMcpServer): RawArgsMcpServer {
  return new RawArgsMcpServer(
    { name, version, tools: answering(tools), instructions: MCP_SERVER_DESCRIPTIONS.get(name) },
    (toolName) => `There is no tool ${toolName}.`,
  );
}

/**
 * A server for a harness that cannot defer tools itself. It lists one small tool
 * until the model calls it, then the real ones under their own names, so nothing
 * that reads a tool's name has to know they were loaded late.
 */
export class OnDemandMcpServer extends RawArgsMcpServer {
  private listed: readonly DroidTool[];

  constructor(server: SdkMcpServer) {
    const tools = answering(server.tools);
    super({ name: server.name, version: server.version, tools }, (toolName) =>
      toolName === LOAD_TOOLS
        ? { content: [{ type: 'text', text: 'These tools are already loaded.' }] }
        : `${toolName} is not loaded. Call ${LOAD_TOOLS} first.`,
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

// The SDK's tools throw on a bad argument; here that has to be an answer.
function answering(tools: readonly DroidTool[]): DroidTool[] {
  return tools.map((entry) => ({ ...entry, handler: safeTool(entry.handler) }));
}
