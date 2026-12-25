import { tmpdir } from 'node:os';
import type { McpServerConfig } from '@factory/droid-sdk';
import {
  OUTSIDE_CHATS_SERVER,
  OUTSIDE_SECRETS_SERVER,
  PROVIDER_KINDS,
  type McpServerGroup,
  type McpServerInfo,
  type McpServerLoad,
  type McpServerOwner,
  type McpSwitchTarget,
  type ProviderKind,
  type ServerEvent,
} from '@droidex/protocol';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

import { normalizeMcpServerName } from './automations/permissionPolicy.js';
import { BOT_MCP_SERVER_NAME } from './bot/botMcpServer.js';
import { LOAD_TOOLS, MCP_SERVER_DESCRIPTIONS } from './deferredTools.js';
import type { FactorySession } from './DroidRuntime.js';
import { errMsg } from './errors.js';
import { readFactoryMcpServers } from './FactoryMcpConfig.js';
import { LIBRARY_MCP_SERVER_NAME } from './library/libraryMcpPolicy.js';
import { mcpSwitches, type SwitchedOffServer } from './mcpSwitches.js';
import { PROJECT_MCP_SERVER_NAME } from './projects/projectMcpPolicy.js';
import { harnessNames } from './providers/providerKind.js';
import { mcpHarnesses, type Harnesses } from './providers/mcpHarnesses.js';
import {
  addressOf,
  definitionsOf,
  estimateTokens,
  homeRelative,
  type HarnessMcp,
  type ListedMcpServer,
} from './providers/mcpListing.js';
import { SESSIONS_MCP_SERVER_NAME } from './sessionsMcpPolicy.js';

const HARNESS_LIMIT_MS = 45_000;

/** The harness whose settings hold the servers DROIDEX hands to the others. */
const SHARED_OWNER = 'droid';

/** A server as it was found, before the switches say which chats get it. */
interface FoundServer {
  owner: McpServerOwner;
  server: ListedMcpServer;
  loads: Pick<McpServerLoad, 'harness' | 'startTokens' | 'measured' | 'note'>[];
  /** Why it has no switch at all. */
  fixed?: string;
}

/**
 * Every MCP server DROIDEX's chats load, harness by harness. Each harness is
 * asked itself, in a session that is never prompted, and its settings are only
 * read. The answers are kept until the page asks for fresh ones.
 */
export class McpOverview {
  private found = new Map<McpServerOwner, FoundServer[]>();
  private groups = new Map<McpServerOwner, McpServerGroup>();
  private cwd: string | undefined;
  private requestId = '';
  private run = 0;
  private harnesses?: Harnesses;

  constructor(
    private readonly openDroid: (cwd?: string) => Promise<FactorySession>,
    private readonly emit: (event: ServerEvent) => void,
  ) {}

  async list(requestId: string, cwd: string | undefined, refresh = false): Promise<void> {
    this.requestId = requestId;
    const isListed = this.cwd === cwd && this.groups.size > 0;
    this.cwd = cwd;
    if (isListed && !refresh) {
      this.publish();
      return;
    }
    const run = ++this.run;
    if (!isListed) this.found = new Map();
    this.groups = new Map(
      (['droidex', ...PROVIDER_KINDS] as const).map((owner) => [
        owner,
        { owner, state: 'loading' },
      ]),
    );
    this.publish();
    const harnesses = (this.harnesses ??= await mcpHarnesses(this.openDroid));
    await Promise.all(
      PROVIDER_KINDS.map((kind) =>
        kind === SHARED_OWNER
          ? this.listShared(run, harnesses)
          : this.listOne(run, kind, harnesses[kind], (listed) => listed),
      ),
    );
  }

  /** Lists again only what adding, removing or signing in to a server can change. */
  async listSharedAgain(requestId: string, cwd: string | undefined): Promise<void> {
    if (this.cwd !== cwd || !this.harnesses) {
      await this.list(requestId, cwd);
      return;
    }
    this.requestId = requestId;
    await this.listShared(this.run, this.harnesses);
  }

  /** The addresses the page never sees, for the switch that needs one. */
  withAddresses(targets: readonly McpSwitchTarget[]): SwitchedOffServer[] {
    return targets.map((target) => {
      const { harness, name, plugin } = target;
      const url = this.found
        .get(harness)
        ?.find(({ server }) => server.name === name && server.plugin === plugin)?.server.url;
      return { harness, name, ...(plugin ? { plugin } : {}), ...(url ? { url } : {}) };
    });
  }

  publish(requestId = this.requestId): void {
    this.requestId = requestId;
    const servers = [...this.groups.keys()].flatMap((owner) =>
      (this.found.get(owner) ?? []).map(serverInfo),
    );
    const count = (status: McpServerInfo['status']) =>
      servers.filter((server) => server.status === status).length;
    this.emit({
      type: 'mcp.catalog',
      requestId,
      ...(this.cwd ? { cwd: this.cwd } : {}),
      servers,
      tools: [],
      summary: {
        total: servers.length,
        connected: count('connected'),
        connecting: count('connecting'),
        failed: count('failed'),
        disabled: count('disabled'),
      },
      groups: [...this.groups.values()],
      chatsBehind: mcpSwitches.chats?.behind() ?? 0,
    });
  }

  private async listOne(
    run: number,
    owner: ProviderKind,
    { list, note }: HarnessMcp,
    ownOnly: (listed: ListedMcpServer[]) => ListedMcpServer[],
  ): Promise<void> {
    let group: McpServerGroup;
    let servers: FoundServer[] = [];
    const signal = AbortSignal.timeout(HARNESS_LIMIT_MS);
    try {
      const listed = await list(this.cwd ?? tmpdir(), signal);
      group = { owner, state: listed ? 'ready' : 'missing', ...(note ? { note } : {}) };
      servers = ownOnly((listed ?? []).filter(isChatServer)).map((server) => ({
        owner,
        server,
        loads: [{ harness: owner, startTokens: server.startTokens, measured: server.measured }],
      }));
    } catch (error) {
      group = {
        owner,
        state: 'failed',
        message: signal.aborted ? `${harnessNames[owner]} did not answer in time.` : errMsg(error),
      };
    }
    this.settle(run, group, servers);
  }

  // The settings of one harness feed two groups: the servers several harnesses
  // get, and the ones only its own chats load. The files alone are enough for
  // the first, so it stays listed while that harness cannot be asked.
  private async listShared(run: number, harnesses: Harnesses): Promise<void> {
    const files = readFactoryMcpServers(this.cwd);
    const own = ownServers(this.cwd, harnesses);
    let listed: ListedMcpServer[] = [];
    const asked = this.listOne(run, SHARED_OWNER, harnesses[SHARED_OWNER], (servers) => {
      listed = servers;
      return servers.filter(({ name }) => !isShared(files, name));
    });
    const settle = async (state: McpServerGroup['state']) => {
      this.settle(run, { owner: 'droidex', state }, [
        ...(await own),
        ...sharedServers(files, listed, harnesses),
      ]);
    };
    await settle('loading');
    await asked;
    await settle('ready');
  }

  private settle(run: number, group: McpServerGroup, servers: FoundServer[]): void {
    // An answer to a listing that has since been asked again is dropped.
    if (run !== this.run) return;
    this.groups.set(group.owner, group);
    this.found.set(group.owner, servers);
    this.publish();
  }
}

// Through these an agent outside DROIDEX reaches it, so no chat is given them.
const OUTSIDE = new Set([OUTSIDE_SECRETS_SERVER, OUTSIDE_CHATS_SERVER].map(normalizeMcpServerName));
const isChatServer = ({ name }: { name: string }) => !OUTSIDE.has(normalizeMcpServerName(name));

type FactoryFiles = ReturnType<typeof readFactoryMcpServers>;

const isShared = ({ servers, problems }: FactoryFiles, name: string) =>
  servers.some(({ config }) => config.name === name) ||
  problems.some((problem) => problem.name === name);

function sharedServers(
  files: FactoryFiles,
  listed: readonly ListedMcpServer[],
  harnesses: Harnesses,
): FoundServer[] {
  const shared = files.servers
    .filter(({ config }) => isChatServer(config))
    .map(({ config, path }): FoundServer => {
      const live = listed.find(({ name }) => name === config.name);
      const url = 'url' in config ? addressOf(config.url) : undefined;
      const server: ListedMcpServer = {
        status: 'unchecked',
        ...live,
        name: config.name,
        origin: homeRelative(path),
        serverType: serverType(config),
        ...(url ? { url } : {}),
      };
      return {
        owner: 'droidex',
        server,
        loads: PROVIDER_KINDS.filter((harness) => harnesses[harness].takesShared).map((harness) =>
          harness === SHARED_OWNER
            ? { harness, startTokens: live?.startTokens, measured: live?.measured }
            : {
                harness,
                startTokens: live?.tools?.length
                  ? startEstimate(harnesses[harness], server)
                  : undefined,
              },
        ),
      };
    });
  const broken = files.problems.map(
    ({ name, path, message }): FoundServer => ({
      owner: 'droidex',
      server: {
        name: name ?? homeRelative(path),
        status: 'failed',
        origin: homeRelative(path),
        error: message,
      },
      loads: [],
      fixed: 'No chat gets it until this is fixed.',
    }),
  );
  return [...shared, ...broken];
}

const serverType = (config: McpServerConfig) => ('url' in config ? config.type : 'stdio');

async function ownServers(cwd: string | undefined, harnesses: Harnesses): Promise<FoundServer[]> {
  const { inAppServers = [], guidance = '' } = (await mcpSwitches.chats?.ownServers(cwd)) ?? {};
  const found = inAppServers.map(({ name, tools }): FoundServer => {
    const server: ListedMcpServer = {
      name,
      status: 'connected',
      origin: 'DROIDEX',
      tools: tools.map(({ name: tool, description = '' }) => ({ name: tool, description })),
      // Only the Library is handed over whole to a harness that defers nothing.
      definitions: definitionsOf(
        name === LIBRARY_MCP_SERVER_NAME
          ? tools.map((tool) => ({
              ...tool,
              inputSchema: zodToJsonSchema(z.object(tool.inputSchema ?? {})),
            }))
          : [{ name: LOAD_TOOLS, inputSchema: {} }],
      ),
    };
    const about = [
      MCP_SERVER_DESCRIPTIONS.get(name),
      name === SESSIONS_MCP_SERVER_NAME ? guidance : '',
    ].join('\n');
    return {
      owner: 'droidex',
      server,
      loads: PROVIDER_KINDS.map((harness) => ({
        harness,
        startTokens: startEstimate(harnesses[harness], server, about),
        note: harnesses[harness].ownNote,
      })),
    };
  });
  const locked = (name: string, fixed: string): FoundServer => ({
    owner: 'droidex',
    server: { name, status: 'connected', origin: 'DROIDEX' },
    loads: [],
    fixed,
  });
  return [
    ...found,
    locked(PROJECT_MCP_SERVER_NAME, 'Only in Projects, which cannot run without it.'),
    locked(BOT_MCP_SERVER_NAME, 'Only in Bot’s own chats, which cannot run without it.'),
  ];
}

const startEstimate = (harness: HarnessMcp, server: ListedMcpServer, about = '') =>
  estimateTokens(harness.sentAtStart(server, about));

function serverInfo({ owner, server, loads, fixed }: FoundServer): McpServerInfo {
  const { name, label, plugin, status, origin, serverType, url, error, requiresAuth, tools } =
    server;
  return {
    name,
    ...(label ? { label } : {}),
    ...(plugin ? { plugin } : {}),
    status,
    origin,
    owner,
    source: 'user',
    isManaged: false,
    ...(serverType ? { serverType } : {}),
    ...(url ? { host: new URL(url).hostname } : {}),
    ...(error ? { error } : {}),
    ...(requiresAuth ? { requiresAuth } : {}),
    ...(tools ? { tools, toolCount: tools.length } : {}),
    ...(fixed ? { fixed } : {}),
    loads: loads.map((load) => serverLoad(owner, server, load)),
  };
}

function serverLoad(
  owner: McpServerOwner,
  { name, plugin, status, fixed }: ListedMcpServer,
  { harness, startTokens, measured, note }: FoundServer['loads'][number],
): McpServerLoad {
  const isOffInHarness = status === 'disabled';
  const definedBy = harnessNames[owner === 'droidex' ? SHARED_OWNER : harness];
  const reason = isOffInHarness ? `Turned off in ${definedBy}’s own settings.` : fixed;
  const isOn = fixed !== undefined || !mcpSwitches.isOff({ harness, name, plugin });
  return {
    harness,
    enabled: !isOffInHarness && isOn,
    ...(startTokens === undefined ? {} : { startTokens }),
    ...(measured ? { measured } : {}),
    ...(reason ? { fixed: reason } : {}),
    ...(note ? { note } : {}),
  };
}
