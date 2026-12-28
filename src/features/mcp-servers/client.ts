import type {
  ConnectorInput,
  McpServerInfo,
  McpServerInput,
  McpSwitchTarget,
  ProviderKind,
} from '@droidex/protocol';

import { bridge } from '../../lib/bridge';

// Apart from `lib/commands`, so it loads with Settings or once a service has to be prepared.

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

/** Signs in Droid alone, with a sign-in no other harness can use. */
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

/** Connects DROIDEX to a server of Droid's settings, for every harness. */
export const signInToAddedServer = (requestId: string, serverName: string, cwd?: string) => {
  bridge.send({
    type: 'mcp.authenticate',
    requestId,
    serverName,
    owner: 'shared',
    ...(cwd ? { cwd } : {}),
  });
};

/** Has this chat, or a new one, able to use a service the composer lists. */
export const prepareServer = (
  requestId: string,
  { name, owner }: McpServerInfo,
  chat: { provider: ProviderKind; appSessionId: string | null; cwd: string | undefined },
) => {
  bridge.send({
    type: 'mcp.prepare',
    requestId,
    serverName: name,
    owner: owner === 'shared' ? 'shared' : 'connector',
    taggableFor: chat.provider,
    ...(chat.appSessionId ? { appSessionId: chat.appSessionId } : {}),
    ...(chat.cwd ? { cwd: chat.cwd } : {}),
  });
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
