import type { McpServerConfig } from '@factory/droid-sdk';
import { SdkMcpServer } from '@factory/droid-sdk/node';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ProviderKind } from '@droidex/protocol';

import { normalizeMcpServerName } from '../automations/permissionPolicy.js';
import { errMsg } from '../errors.js';
import type { ServedTool, ToolHandlerResult } from '../mcpToolUtils.js';
import { mcpSwitches } from '../mcpSwitches.js';
import { nextInteractionRequestId, type ProviderInteractions } from '../providers/interactions.js';
import type { StartedLocalMcpResources } from '../SessionLifecycle.js';
import { CONNECTOR_CONFIRMATION, connectorAsks } from './connectorPolicy.js';
import {
  connectorDescription,
  connectors,
  type Connectors,
  type ConnectorState,
} from './Connectors.js';
import type { ConnectorTool } from './connectorsFile.js';

interface ConnectorChat {
  ref: { readonly id: string };
  kind: ProviderKind;
  interactions: () => ProviderInteractions;
}

/** A connector's tools as an MCP server, the same for every harness. */
class ConnectorServer extends SdkMcpServer {
  readonly label: string;
  readonly description: string;

  constructor(connector: ConnectorState, chat: ConnectorChat, service: Connectors = connectors) {
    const { name, tools } = connector;
    super({ name, tools: tools.map((tool) => served(connector, tool, chat, service)) });
    this.label = connector.label;
    this.description = connectorDescription(connector);
  }
}

/**
 * Adds the user's connected services to a chat's servers. It asks no service anything,
 * and one that cannot be given is left out: a connector never stops a chat from opening.
 */
export async function withConnectors(
  mcp: StartedLocalMcpResources,
  kind: ProviderKind,
  /** Its id is not known until the harness has opened it. */
  ref: { readonly id: string },
  interactionsFor: (ref: { id: string }) => ProviderInteractions,
  service: Connectors = connectors,
): Promise<StartedLocalMcpResources> {
  const chat: ConnectorChat = { ref, kind, interactions: () => interactionsFor(ref) };
  const { projectRole } = mcp;
  if (mcp.botTools || (projectRole && projectRole !== 'worker')) return mcp;
  let listed: ConnectorState[];
  try {
    listed = await service.list();
  } catch (error) {
    console.warn('This chat opened without the connected services:', errMsg(error));
    return mcp;
  }
  const taken = new Set(
    [...mcp.configs, ...(mcp.inAppServers ?? [])].map(({ name }) => normalizeMcpServerName(name)),
  );
  const isUsable = ({ name, state }: ConnectorState) => state !== 'signed-out' && !taken.has(name);
  const wanted = listed.filter(({ name, tools }) => tools.length > 0 && !isOff(kind, name));
  const missing = wanted.filter((connector) => !isUsable(connector)).map(({ label }) => label);
  const servers = wanted
    .filter(isUsable)
    .map((connector) => new ConnectorServer(connector, chat, service));
  if (mcp.inAppServers)
    return {
      ...mcp,
      inAppServers: [...mcp.inAppServers, ...servers],
      connectors: { names: servers.map(({ name }) => name), missing },
    };
  const { lightMcpServer } = await import('../onDemandMcpServer.js');
  const started: {
    listener: StartedLocalMcpResources['servers'][number];
    config: McpServerConfig;
  }[] = [];
  for (const server of servers) {
    const listener = lightMcpServer(kind, server);
    try {
      started.push({ listener, config: await listener.start() });
    } catch (error) {
      console.warn(`This chat opened without ${server.name}:`, errMsg(error));
      missing.push(server.label);
    }
  }
  const names = started.map(({ config }) => config.name);
  return {
    ...mcp,
    servers: [...mcp.servers, ...started.map(({ listener }) => listener)],
    configs: [...mcp.configs, ...started.map(({ config }) => config)],
    ownedMcpServerNames: [...(mcp.ownedMcpServerNames ?? []), ...names],
    connectors: { names, missing },
  };
}

const isOff = (harness: ProviderKind, name: string) =>
  mcpSwitches.isOff({ owner: 'connector', harness, name });

function served(
  connector: ConnectorState,
  tool: ConnectorTool,
  chat: ConnectorChat,
  service: Connectors,
): ServedTool {
  const { name: server, label } = connector;
  const asks = connectorAsks(tool);
  return {
    name: tool.name,
    description: tool.description,
    jsonSchema: tool.inputSchema,
    annotations: { readOnlyHint: asks === 'never', destructiveHint: asks === 'always' },
    handler: async (input, signal) => {
      try {
        if (isOff(chat.kind, server))
          return failure(`The user switched ${label} off for this chat's harness.`);
        if (asks !== 'never') {
          const refusal = await askUser({ server, label, tool, input, signal, chat, asks });
          if (refusal) return failure(refusal);
        }
        return toolResult(await service.call(server, tool, input, signal));
      } catch (error) {
        return failure(errMsg(error));
      }
    },
  };
}

/** Puts the change to the user. Undefined once they allow it, otherwise what to tell the model. */
async function askUser({
  server,
  label,
  tool,
  input,
  signal,
  chat,
  asks,
}: {
  server: string;
  label: string;
  tool: ConnectorTool;
  input: Record<string, unknown>;
  signal: AbortSignal | undefined;
  chat: ConnectorChat;
  asks: 'until-allowed' | 'always';
}): Promise<string | undefined> {
  const canAlwaysAllow = asks === 'until-allowed';
  const outcome = await chat.interactions().requestApproval({
    request: {
      appSessionId: chat.ref.id,
      requestId: nextInteractionRequestId(),
      kind: 'mcp',
      connector: label,
      title: tool.remoteName,
      detail: JSON.stringify(input, null, 2),
      canAlwaysAllow,
      raw: { toolName: `mcp__${server}__${tool.name}`, input },
    },
    confirmationType: CONNECTOR_CONFIRMATION,
    signal,
    ...(canAlwaysAllow ? { signature: `connector::${server}::${tool.name}` } : {}),
  });
  if (outcome.startsWith('proceed') && !signal?.aborted) return undefined;
  if (outcome === 'cancel' || signal?.aborted)
    return `The turn ended before the user answered, so nothing was changed in ${label}.`;
  return `The user did not allow this, so nothing was changed in ${label}. Go on without it.`;
}

const failure = (text: string): ToolHandlerResult => ({
  isError: true,
  content: [{ type: 'text', text }],
});

/** Every harness shows text and pictures; anything else is handed over as text. */
function toolResult({ content, structuredContent, isError }: CallToolResult): ToolHandlerResult {
  const parts = content.map((item) => {
    if (item.type === 'text') return { type: 'text' as const, text: item.text };
    if (item.type === 'image')
      return { type: 'image' as const, data: item.data, mimeType: item.mimeType };
    if (item.type === 'resource' && 'text' in item.resource)
      return { type: 'text' as const, text: item.resource.text };
    if (item.type === 'resource_link')
      return { type: 'text' as const, text: `${item.name}: ${item.uri}` };
    return { type: 'text' as const, text: `(${item.type} content is not shown here)` };
  });
  if (!parts.length && structuredContent)
    parts.push({ type: 'text', text: JSON.stringify(structuredContent) });
  return { content: parts, ...(isError ? { isError } : {}) };
}
