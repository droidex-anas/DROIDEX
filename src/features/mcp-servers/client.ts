import type { ConnectorInput, McpServerInput, McpSwitchTarget } from '@droidex/protocol';

import { bridge } from '../../lib/bridge';

// What only the MCP servers page asks for, apart from `lib/commands` so it loads with Settings.

export const addMcpServer = (requestId: string, server: McpServerInput, cwd?: string) => {
  bridge.send({ type: 'mcp.add', requestId, server, ...(cwd ? { cwd } : {}) });
};

export const removeMcpServer = (requestId: string, serverName: string, cwd?: string) => {
  bridge.send({ type: 'mcp.remove', requestId, serverName, ...(cwd ? { cwd } : {}) });
};

/** Every harness's servers, answered as each harness replies. */
export const listEveryMcpServer = (requestId: string, refresh: boolean, cwd?: string) => {
  bridge.send({
    type: 'mcp.list',
    requestId,
    overview: true,
    refresh,
    ...(cwd ? { cwd } : {}),
  });
};

export const switchMcpServers = (
  requestId: string,
  change: { targets: McpSwitchTarget[]; enabled: boolean; restartOpenChats?: boolean },
  cwd?: string,
) => {
  bridge.send({ type: 'mcp.toggle', requestId, ...change, ...(cwd ? { cwd } : {}) });
};

export const authenticateMcpServer = (requestId: string, serverName: string, cwd?: string) => {
  bridge.send({ type: 'mcp.authenticate', requestId, serverName, ...(cwd ? { cwd } : {}) });
};

export const connectService = (requestId: string, connector: ConnectorInput) => {
  bridge.send({ type: 'mcp.add', requestId, connector });
};

export const disconnectService = (requestId: string, serverName: string) => {
  bridge.send({ type: 'mcp.remove', requestId, serverName, owner: 'connector' });
};

export const signInToConnector = (requestId: string, serverName: string) => {
  bridge.send({ type: 'mcp.authenticate', requestId, serverName, owner: 'connector' });
};

export const cancelConnectorSignIn = (requestId: string, serverName: string) => {
  bridge.send({
    type: 'mcp.authenticate',
    requestId,
    serverName,
    owner: 'connector',
    cancel: true,
  });
};
