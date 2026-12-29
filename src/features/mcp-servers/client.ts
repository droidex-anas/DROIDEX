import type {
  ConnectorInput,
  McpServerInfo,
  McpServerInput,
  McpSwitchTarget,
  ProviderKind,
} from '@droidex/protocol';

import { bridge } from '../../lib/bridge';

// Apart from `lib/commands`, so it loads with Settings or once the composer lists services.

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

/** The chat a service is tagged in, open or about to start. */
export interface TagChat {
  provider: ProviderKind;
  appSessionId: string | null;
  cwd: string | undefined;
}

const tagTarget = ({ provider, appSessionId, cwd }: TagChat) => ({
  taggableFor: provider,
  ...(appSessionId ? { appSessionId } : {}),
  ...(cwd ? { cwd } : {}),
});

export const listTaggableServers = (requestId: string, chat: TagChat) => {
  bridge.send({ type: 'mcp.list', requestId, ...tagTarget(chat) });
};

/** Has this chat, or a new one, able to use a service the composer lists. False when it could not be asked. */
export const prepareServer = (requestId: string, { name, owner }: McpServerInfo, chat: TagChat) =>
  bridge.send({
    type: 'mcp.prepare',
    requestId,
    serverName: name,
    owner: owner === 'shared' ? 'shared' : 'connector',
    ...tagTarget(chat),
  });

export const cancelConnectorSignIn = (requestId: string, serverName: string) => {
  bridge.send({
    type: 'mcp.authenticate',
    requestId,
    serverName,
    owner: 'connector',
    cancel: true,
  });
};
