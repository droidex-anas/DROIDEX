import type { ProviderKind } from '@droidex/protocol';
import type { SdkMcpServer } from '@factory/droid-sdk/node';
import { LOAD_TOOLS, MCP_SERVER_DESCRIPTIONS } from './deferredTools.js';
import { RawArgsMcpServer, safeTool, type ServedTool } from './mcpToolUtils.js';

/** A server, with what the model reads of it before its tools load when that is not fixed. */
type DescribedServer = SdkMcpServer & { readonly description?: string };

export const serverDescription = ({ name, description }: DescribedServer): string =>
  description ?? MCP_SERVER_DESCRIPTIONS.get(name) ?? '';

/** Whether a harness loads tool definitions only when a chat needs them. */
const DEFERS_TOOLS: Record<ProviderKind, boolean> = {
  claude: true,
  codex: true,
  devin: true,
  droid: true,
  opencode: false,
};

/** A server that adds next to nothing to a chat until its tools are used. */
export function lightMcpServer(kind: ProviderKind, server: DescribedServer): RawArgsMcpServer {
  return DEFERS_TOOLS[kind] ? describedMcpServer(server) : new OnDemandMcpServer(server);
}

/**
 * A server for a harness that defers tools itself. Until it loads them, the
 * model reads only the server's instructions. The Library's goes to every
 * harness this way: the memory header names its tools, so none may be hidden
 * behind a call to load them.
 */
export function describedMcpServer(server: DescribedServer): RawArgsMcpServer {
  const { name, version, tools } = server;
  return new RawArgsMcpServer(
    { name, version, tools: answering(tools), instructions: serverDescription(server) },
    (toolName) => `There is no tool ${toolName}.`,
  );
}

/**
 * A server for a harness that cannot defer tools itself. It lists one small tool
 * until the model calls it, then the real ones under their own names, so nothing
 * that reads a tool's name has to know they were loaded late.
 */
export class OnDemandMcpServer extends RawArgsMcpServer {
  private listed: readonly ServedTool[];

  constructor(server: DescribedServer) {
    const tools = answering(server.tools);
    super({ name: server.name, version: server.version, tools }, (toolName) =>
      toolName === LOAD_TOOLS
        ? { content: [{ type: 'text', text: 'These tools are already loaded.' }] }
        : `${toolName} is not loaded. Call ${LOAD_TOOLS} first.`,
    );
    this.listed = [
      {
        name: LOAD_TOOLS,
        description: `Loads these tools, ready for your next step. ${serverDescription(server)}`,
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
function answering(tools: readonly ServedTool[]): ServedTool[] {
  return tools.map((entry) => ({ ...entry, handler: safeTool(entry.handler) }));
}
