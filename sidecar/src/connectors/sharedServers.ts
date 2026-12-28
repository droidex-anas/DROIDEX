import { setTimeout as delay } from 'node:timers/promises';

import type { McpServerConfig } from '@factory/droid-sdk';
import {
  OUTSIDE_CHATS_SERVER,
  OUTSIDE_SECRETS_SERVER,
  PROVIDER_KINDS,
  type ProviderKind,
} from '@droidex/protocol';

import { normalizeMcpServerName } from '../automations/permissionPolicy.js';
import { errMsg } from '../errors.js';
import { loadFactoryMcpServers } from '../FactoryMcpConfig.js';
import { mcpSwitches } from '../mcpSwitches.js';
import { sharedServersOff } from '../providers/droid/droidOff.js';
import { mcpHarnesses } from '../providers/mcpHarnesses.js';
import { connectors, headersOf, type Connectors, type ConnectorState } from './Connectors.js';

/** A server of Droid's settings that is reached by its address. */
export type RemoteServer = Extract<McpServerConfig, { url: string }>;

type Answer =
  /** It is not asked: it starts from a command, or has an address DROIDEX does not call. */
  | { state: 'unasked' }
  | { state: 'ready' }
  /** It wants a sign-in. `problem` is set where its settings hold the access it turned down. */
  | { state: 'refused'; problem?: string }
  /** Nothing came back. A harness given it waits for it too, some before they answer anything. */
  | { state: 'silent'; problem: string }
  | { state: 'failed'; problem: string };

/** How a server of Droid's settings stands for the chats it is shared with. */
export type SharedStanding =
  | Answer
  | { state: 'pending' }
  /** The user connected DROIDEX to it, and every chat gets that connection in its place. */
  | { state: 'connection'; connection: ConnectorState };

/** Only so long is a chat kept from opening by a server that has not said if it wants a sign-in. */
const OPENING_LIMIT_MS = 3_000;
const ANSWER_KEPT_MS = 10 * 60_000;
const FAILURE_KEPT_MS = 15_000;

/**
 * What the servers of Droid's settings need before a chat can use them. A harness given one
 * that wants a sign-in opens a browser page of its own or drops it unsaid, so DROIDEX asks
 * first, and signs in to it as one of its own connectors, which every harness gets.
 */
export class SharedServers {
  private readonly answers = new Map<string, { answer: Promise<Answer>; until: number }>();

  constructor(private readonly service: Connectors = connectors) {}

  /** How each server stands, by name. One that has not answered within the limit is pending. */
  async standings(
    configs: readonly McpServerConfig[],
    { withinMs, refresh = false }: { withinMs?: number; refresh?: boolean } = {},
  ): Promise<Map<string, SharedStanding>> {
    const limit =
      withinMs === undefined
        ? undefined
        : delay(withinMs, { state: 'pending' } as const, { ref: false });
    const standing = async (config: McpServerConfig): Promise<SharedStanding> => {
      if (!('url' in config)) return { state: 'unasked' };
      const connection = await this.connectionTo(config);
      if (connection) return { state: 'connection', connection };
      return this.answerOf(config, refresh);
    };
    return new Map(
      await Promise.all(
        configs.map(async (config) => {
          const asked = standing(config);
          return [config.name, await (limit ? Promise.race([asked, limit]) : asked)] as const;
        }),
      ),
    );
  }

  /**
   * The servers a chat on this harness is given as they are in the settings, and the names
   * of those left out because they did not answer.
   */
  async given(
    kind: ProviderKind,
    cwd: string | undefined,
    configured?: readonly McpServerConfig[],
  ): Promise<{ servers: McpServerConfig[]; unanswered: string[] }> {
    const wanted = await addedServers(kind, cwd, configured);
    if (kind === 'droid') {
      // Droid may have signed in to one itself, so it goes without only what DROIDEX gives it.
      const connections = await Promise.all(
        wanted.map(async (config) => 'url' in config && (await this.connectionTo(config))),
      );
      const servers = wanted.filter((_, index) => {
        const connection = connections[index];
        return !connection || connection.state === 'signed-out';
      });
      return { servers, unanswered: [] };
    }
    const standings = await this.standings(wanted, { withinMs: OPENING_LIMIT_MS });
    // One may have been switched off while it was asked.
    const off = sharedServersOff(kind, cwd);
    const isIn = (states: readonly SharedStanding['state'][], { name }: McpServerConfig) => {
      const standing = standings.get(name);
      return standing !== undefined && states.includes(standing.state) && !off.has(name);
    };
    return {
      servers: wanted.filter((server) => isIn(['ready', 'unasked', 'failed'], server)),
      unanswered: wanted
        .filter((server) => isIn(['pending', 'silent'], server))
        .map(({ name }) => name),
    };
  }

  /** Signs DROIDEX in to it, for every harness but the ones the user switched it off for. */
  async connect(
    server: RemoteServer,
    cwd: string | undefined,
    openUrl: (url: string, name: string) => void,
  ): Promise<string> {
    const known = await this.connectionTo(server);
    if (known) {
      await this.service.signIn(known.name, openUrl);
      return known.name;
    }
    return this.service.addServer(server, openUrl, (name) => {
      const off = PROVIDER_KINDS.filter((kind) => sharedServersOff(kind, cwd).has(server.name));
      return mcpSwitches.set(
        off.map((harness) => ({ owner: 'connector', harness, name })),
        false,
      );
    });
  }

  private async connectionTo(config: RemoteServer): Promise<ConnectorState | undefined> {
    try {
      return await this.service.connectionTo(config);
    } catch (error) {
      console.warn('Could not read the connected services:', errMsg(error));
      return undefined;
    }
  }

  /** Only the first question keeps anyone waiting. After that an old answer stands until the next. */
  private answerOf(config: RemoteServer, refresh: boolean): Promise<Answer> {
    const key = JSON.stringify([config.type, config.url, config.headers]);
    const known = this.answers.get(key);
    if (known && !refresh && known.until > Date.now()) return known.answer;
    const asked = { answer: ask(config), until: Number.POSITIVE_INFINITY };
    const isRenewal = known !== undefined && !refresh;
    if (isRenewal) known.until = Number.POSITIVE_INFINITY;
    else this.answers.set(key, asked);
    void asked.answer.then(({ state }) => {
      asked.until =
        Date.now() + (state === 'failed' || state === 'silent' ? FAILURE_KEPT_MS : ANSWER_KEPT_MS);
      if (isRenewal && this.answers.get(key) === known) this.answers.set(key, asked);
    });
    return isRenewal ? known.answer : asked.answer;
  }
}

/** The servers of Droid's settings that are on for this harness and that it can run. */
export async function addedServers(
  kind: ProviderKind,
  cwd: string | undefined,
  configured: readonly McpServerConfig[] = loadFactoryMcpServers(cwd),
): Promise<McpServerConfig[]> {
  const { sharedTransports } = (await mcpHarnesses())[kind];
  const off = sharedServersOff(kind, cwd);
  return configured.filter(
    (server) =>
      isChatServer(server) &&
      !off.has(server.name) &&
      sharedTransports.includes('url' in server ? server.type : 'stdio'),
  );
}

// Through these an agent outside DROIDEX reaches it, so no chat is given them.
const OUTSIDE = new Set([OUTSIDE_SECRETS_SERVER, OUTSIDE_CHATS_SERVER].map(normalizeMcpServerName));
export const isChatServer = ({ name }: { name: string }) =>
  !OUTSIDE.has(normalizeMcpServerName(name));

async function ask(server: RemoteServer): Promise<Answer> {
  const { name, type, url, headers } = server;
  const [
    { ConnectorClient, connectorProblem, isRedirect, isTimeout },
    { SignInNeeded, isCallable },
  ] = await Promise.all([import('./connectorClient.js'), import('./connectorSignIn.js')]);
  if (!isCallable(new URL(url))) return { state: 'unasked' };
  const access = headersOf(server);
  const client = new ConnectorClient(name, url, { headers: () => Promise.resolve(access) }, type);
  try {
    await client.listTools();
    return { state: 'ready' };
  } catch (error) {
    if (error instanceof SignInNeeded)
      return headers.length
        ? {
            state: 'refused',
            problem: `${name} did not accept the token or headers in Droid’s settings.`,
          }
        : { state: 'refused' };
    // A harness follows it to the address it moved to; DROIDEX does not.
    if (isRedirect(error)) return { state: 'unasked' };
    return {
      state: isTimeout(error) ? 'silent' : 'failed',
      problem: connectorProblem(name, error),
    };
  } finally {
    await client.close();
  }
}

export const sharedServers = new SharedServers();
