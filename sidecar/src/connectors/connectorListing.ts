import { LOAD_TOOLS } from '../deferredTools.js';
import { definitionsOf, type ListedMcpServer } from '../providers/mcpListing.js';
import { connectorAsks } from './connectorPolicy.js';
import { connectorDescription, type ConnectorState } from './Connectors.js';

export const CONNECTOR_STATUS = {
  connected: 'connected',
  'signed-out': 'disconnected',
  'signing-in': 'connecting',
  unreachable: 'failed',
} as const;

/** The connectors as the settings page lists servers, with which of their tools ask first. */
export function connectorsAsServers(
  listed: readonly ConnectorState[],
): { server: ListedMcpServer; description: string }[] {
  return listed.map((connector) => ({
    description: connectorDescription(connector),
    server: {
      name: connector.name,
      label: connector.label,
      status: CONNECTOR_STATUS[connector.state],
      origin: connector.url ? new URL(connector.url).host : '',
      serverType: 'http',
      url: connector.url,
      ...(connector.problem ? { error: connector.problem } : {}),
      ...(connector.state === 'signed-out' ? { requiresAuth: true } : {}),
      tools: connector.tools.map((tool) => ({
        name: tool.remoteName,
        ...(tool.description ? { description: tool.description } : {}),
        ...(connectorAsks(tool) === 'never' ? {} : { asksFirst: true }),
      })),
      definitions: definitionsOf([{ name: LOAD_TOOLS, inputSchema: {} }]),
    },
  }));
}
