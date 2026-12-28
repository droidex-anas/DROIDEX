import type { McpServerInfo, ProviderKind } from '@droidex/protocol';

import type { ChatServers, OpenChats } from './chatMcpServers.js';
import { switchedOnConnectors } from './connectors/connectorGateway.js';
import { connectors, type Connectors, type ConnectorState } from './connectors/Connectors.js';
import {
  addedServers,
  sharedServers,
  type SharedServers,
  type SharedStanding,
} from './connectors/sharedServers.js';
import { mcpHarnesses } from './providers/mcpHarnesses.js';

/** The chat a prompt is written for: an open one, or a new one on this harness. */
export interface TagChat {
  harness: ProviderKind;
  cwd?: string;
  appSessionId?: string;
}

type Standing = Pick<McpServerInfo, 'status' | 'requiresAuth' | 'error'>;

/** The services a prompt can name, and what each needs before the chat can use it. */
export class TaggableServers {
  constructor(
    private readonly chats: Pick<OpenChats, 'serversOf' | 'restart'>,
    private readonly service: Connectors = connectors,
    private readonly shared: SharedServers = sharedServers,
  ) {}

  /** `withinMs` bounds the wait for added servers that have not said if they want a sign-in. */
  async list(
    { harness, cwd, appSessionId }: TagChat,
    withinMs?: number,
  ): Promise<{ servers: McpServerInfo[]; isComplete: boolean }> {
    const chat = appSessionId ? this.chats.serversOf(appSessionId) : undefined;
    const { ownNewChatsOnly } = (await mcpHarnesses())[harness];
    // Codex does not tell which connectors a chat from before began with.
    const isUnknown = ownNewChatsOnly && appSessionId !== undefined && (chat?.isResumed ?? true);
    const connected = switchedOnConnectors(await this.service.list(), harness);
    const configs = await addedServers(harness, cwd);
    const standings = await this.shared.standings(configs, { withinMs });
    const servers = [
      ...connected.map((connector) =>
        info(connector, 'connector', {
          ...connectorStanding(connector),
          ...(isUnknown && connector.state === 'connected' ? { status: 'unchecked' } : {}),
          ...absent(connector.name, chat, ownNewChatsOnly),
        }),
      ),
      ...configs.flatMap((config) => {
        const standing = standings.get(config.name);
        if (!standing || standing.state === 'pending') return [];
        // Droid keeps its own while the connection is signed out.
        if (
          standing.state === 'connection' &&
          (harness !== 'droid' || standing.connection.state !== 'signed-out')
        )
          return [];
        const { name } = config;
        const shown = addedStanding(
          standing,
          harness,
          !chat?.isReopening && chat?.failed.includes(name),
        );
        return info({ name, ...('url' in config ? { url: config.url } : {}) }, 'shared', {
          ...shown,
          ...(shown.status === 'unchecked' ? absent(name, chat) : {}),
        });
      }),
    ];
    const isComplete = ![...standings.values()].some(({ state }) => state === 'pending');
    return { servers, isComplete };
  }

  /**
   * Has the chat able to use this service. Undefined when only a new chat can have it.
   * `onConnected` runs once DROIDEX has a connection it did not have.
   */
  async prepare(
    target: { name: string; owner: 'connector' | 'shared' },
    chat: TagChat,
    openUrl: (url: string, name: string) => void,
    onConnected: () => Promise<void>,
  ): Promise<McpServerInfo | undefined> {
    let isNew = false;
    const noteConnected = () => {
      isNew = true;
      return onConnected();
    };
    const name =
      target.owner === 'connector'
        ? await this.readyConnector(target.name, openUrl, noteConnected)
        : await this.readyAdded(target.name, chat, openUrl, noteConnected);
    const find = async () =>
      (await this.list(chat, 0)).servers.find((server) => server.name === name);
    const found = await find();
    const { appSessionId } = chat;
    if (!found || !appSessionId) return found;
    // An open chat still holds the connection that a new sign-in ended.
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- A sign-in above sets it.
    if (!isNew && (found.status === 'connected' || found.status === 'unchecked')) return found;
    const open = this.chats.serversOf(appSessionId);
    const { ownNewChatsOnly } = (await mcpHarnesses())[chat.harness];
    const beganWithIt = open !== undefined && !open.isResumed && open.names.includes(name);
    if (found.owner === 'connector' && ownNewChatsOnly && !beganWithIt) return undefined;
    if (!open) return found;
    this.chats.restart(appSessionId);
    return find();
  }

  private async readyConnector(
    name: string,
    openUrl: (url: string, name: string) => void,
    onConnected: () => Promise<void>,
  ): Promise<string> {
    const connector = (await this.service.list()).find((candidate) => candidate.name === name);
    if (connector?.state === 'unreachable') await this.service.readTools(connector.id);
    else if (connector?.state !== 'connected') {
      await this.service.signIn(name, openUrl);
      await onConnected();
    }
    return name;
  }

  private async readyAdded(
    name: string,
    { harness, cwd }: TagChat,
    openUrl: (url: string, name: string) => void,
    onConnected: () => Promise<void>,
  ): Promise<string> {
    const config = (await addedServers(harness, cwd)).find((server) => server.name === name);
    if (!config) throw new Error(`${name} is no longer among your added servers.`);
    const standing = (await this.shared.standings([config], { refresh: true })).get(name);
    if (standing?.state === 'connection')
      return this.readyConnector(standing.connection.name, openUrl, onConnected);
    if (standing && 'problem' in standing) throw new Error(standing.problem);
    if (standing?.state !== 'refused' || !('url' in config)) return name;
    const connector = await this.shared.connect(config, cwd, openUrl);
    await onConnected();
    return connector;
  }
}

function connectorStanding({ state, problem }: ConnectorState): Standing {
  if (state === 'connected') return { status: 'connected' };
  if (state === 'unreachable') return { status: 'failed', error: problem };
  return { status: 'disconnected', requiresAuth: true };
}

function addedStanding(
  standing: SharedStanding,
  harness: ProviderKind,
  hasFailed: boolean | undefined,
): Standing {
  // Droid signs in to these itself, and only an open chat shows whether it has.
  const isLeftToDroid = standing.state === 'refused' || standing.state === 'connection';
  if (isLeftToDroid && harness === 'droid' && !hasFailed)
    return { status: 'unchecked', requiresAuth: true };
  if (standing.state === 'refused' && !standing.problem)
    return { status: 'disconnected', requiresAuth: true };
  if ('problem' in standing) return { status: 'failed', error: standing.problem };
  return { status: hasFailed ? 'failed' : 'unchecked' };
}

/** For a service an open chat was not given, which it is once it reopens. */
function absent(
  name: string,
  chat: ChatServers | undefined,
  isForNewChatsOnly = false,
): Pick<Standing, 'status'> | Record<string, never> {
  if (!chat || chat.names.includes(name) || (chat.isReopening && !isForNewChatsOnly)) return {};
  return { status: 'disconnected' };
}

const info = (
  { name, label, url }: { name: string; label?: string; url?: string },
  owner: 'connector' | 'shared',
  standing: Standing,
): McpServerInfo => ({
  name,
  ...(label ? { label } : {}),
  ...(url ? { host: new URL(url).hostname } : {}),
  source: 'user',
  isManaged: false,
  owner,
  ...standing,
});
