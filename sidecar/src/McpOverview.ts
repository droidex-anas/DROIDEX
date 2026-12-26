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
import { connectorsAsServers } from './connectors/connectorListing.js';
import { connectors } from './connectors/Connectors.js';
import { LOAD_TOOLS, MCP_SERVER_DESCRIPTIONS } from './deferredTools.js';
import { errMsg } from './errors.js';
import { LIBRARY_MCP_SERVER_NAME } from './library/libraryMcpPolicy.js';
import { mcpSwitches, type SwitchedOffServer } from './mcpSwitches.js';
import { PROJECT_MCP_SERVER_NAME } from './projects/projectMcpPolicy.js';
import { harnessNames } from './providers/providerKind.js';
import { mcpHarnesses, type Harnesses } from './providers/mcpHarnesses.js';
import {
  definitionsOf,
  estimateTokens,
  sentAsLine,
  type HarnessMcp,
  type ListedMcpServer,
} from './providers/mcpListing.js';
import { SESSIONS_MCP_SERVER_NAME } from './sessionsMcpPolicy.js';
import { SERVER_RULES } from './toolGuide.js';

const HARNESS_LIMIT_MS = 45_000;

/** A server as it was found, before the switches say which chats get it. */
interface FoundServer {
  owner: McpServerOwner;
  server: ListedMcpServer;
  loads: Pick<McpServerLoad, 'harness' | 'startTokens' | 'measured' | 'note'>[];
  /** Why it has no switch at all. */
  fixed?: string;
}

/** Settings reads configuration and local tool definitions without opening a chat. */
export class McpOverview {
  private found = new Map<McpServerOwner, FoundServer[]>();
  private groups = new Map<McpServerOwner, McpServerGroup>();
  private cwd: string | undefined;
  private requestId = '';
  private run = 0;
  private harnesses?: Harnesses;

  constructor(private readonly emit: (event: ServerEvent) => void) {}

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
      (['droidex', 'connector', ...PROVIDER_KINDS] as const).map((owner) => [
        owner,
        { owner, state: 'loading' },
      ]),
    );
    this.publish();
    const harnesses = (this.harnesses ??= await mcpHarnesses());
    if (this.run !== run) return;
    await Promise.all([
      ownServers(cwd, harnesses).then((servers) => {
        this.settle(run, { owner: 'droidex', state: 'ready' }, servers);
      }),
      this.settleConnectors(run, harnesses, refresh),
      ...PROVIDER_KINDS.map((kind) => this.listOne(run, kind, harnesses)),
    ]);
  }

  /** Answers a change to a connector, and shows it on the page that is open now. */
  async listConnectors(requestId: string): Promise<void> {
    await this.settleConnectors(this.run, (this.harnesses ??= await mcpHarnesses()), false);
    if (requestId !== this.requestId) this.publish(requestId);
  }

  /** Open chats keep the connectors they opened with; one harness does even after a restart. */
  async noteConnectorsChanged(): Promise<void> {
    const harnesses = (this.harnesses ??= await mcpHarnesses());
    mcpSwitches.noteChanged(
      PROVIDER_KINDS.map((harness) => ({
        harness,
        newChatsOnly: harnesses[harness].ownNewChatsOnly,
      })),
    );
  }

  private async settleConnectors(
    run: number,
    harnesses: Harnesses,
    refresh: boolean,
  ): Promise<void> {
    try {
      if (refresh) await connectors.check();
      const listed = connectorsAsServers(await connectors.list());
      this.settle(
        run,
        { owner: 'connector', state: 'ready' },
        listed.map(
          ({ server, description }): FoundServer => ({
            owner: 'connector',
            server,
            loads: PROVIDER_KINDS.map((harness) => ({
              harness,
              ...(server.requiresAuth
                ? {}
                : {
                    startTokens: estimateTokens(
                      harnesses[harness].sentAtStart(server, description),
                    ),
                  }),
              ...ownNote(harnesses[harness]),
            })),
          }),
        ),
      );
    } catch (error) {
      this.settle(run, { owner: 'connector', state: 'failed', message: errMsg(error) }, []);
    }
  }

  /** Validate each switch against the current catalog and its owning source. */
  resolveTargets(
    targets: readonly McpSwitchTarget[],
    cwd: string | undefined,
  ): SwitchedOffServer[] {
    const rows = [...this.found.values()].flat();
    return targets.map((target) => {
      const { owner, harness, name, plugin, project } = target;
      const row = rows.find(
        (row) =>
          row.owner === owner &&
          row.server.name === name &&
          row.server.plugin === plugin &&
          row.server.project === project &&
          row.loads.some((load) => load.harness === harness),
      );
      if (
        cwd !== this.cwd ||
        !row ||
        row.fixed ||
        row.server.fixed ||
        row.server.status === 'disabled'
      )
        throw new Error('This server changed. Refresh MCP servers and try again.');
      const isGivenByDroidex = owner === 'droidex' || owner === 'connector';
      const newChatsOnly = isGivenByDroidex && this.harnesses?.[harness].ownNewChatsOnly;
      return {
        owner,
        harness,
        name,
        ...(newChatsOnly ? { newChatsOnly } : {}),
        ...(project ? { project } : {}),
        ...(plugin ? { plugin } : {}),
      };
    });
  }

  private publish(requestId = this.requestId): void {
    const connections = new Map<string, number>();
    const servers = [...this.groups.keys()].flatMap((owner) =>
      (this.found.get(owner) ?? []).map((row) => {
        const info = serverInfo(row);
        const key = row.server.connection;
        if (key) {
          if (!connections.has(key)) connections.set(key, connections.size);
          info.connectionId = connections.get(key);
        }
        return info;
      }),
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
      ...mcpSwitches.chats?.behind(),
    });
  }

  private async listOne(run: number, owner: ProviderKind, harnesses: Harnesses): Promise<void> {
    const { list, note } = harnesses[owner];
    let group: McpServerGroup;
    let servers: FoundServer[] = [];
    const signal = AbortSignal.timeout(HARNESS_LIMIT_MS);
    try {
      const listed = await list(this.cwd, signal);
      group = { owner, state: listed ? 'ready' : 'missing', ...(note ? { note } : {}) };
      servers = (listed ?? []).filter(isChatServer).map((server) => ({
        owner: server.shared ? 'shared' : owner,
        server,
        loads: server.shared
          ? PROVIDER_KINDS.filter((kind) => harnesses[kind].takesShared).map((harness) => ({
              harness,
            }))
          : [{ harness: owner, startTokens: server.startTokens, measured: server.measured }],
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
      SERVER_RULES.get(name),
      name === SESSIONS_MCP_SERVER_NAME ? guidance : '',
    ].join('\n');
    return {
      owner: 'droidex',
      server,
      loads: PROVIDER_KINDS.map((harness) => ({
        harness,
        startTokens: startEstimate(harnesses[harness], server, about),
        ...ownNote(harnesses[harness]),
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

const ownNote = ({ ownNewChatsOnly }: HarnessMcp): { note?: string } =>
  ownNewChatsOnly ? { note: 'new chats only, even after a restart' } : {};

/** Every chat reads of a server in the tool guide, and some harnesses repeat its description. */
function startEstimate(harness: HarnessMcp, server: ListedMcpServer, guide: string): number {
  const line = sentAsLine(server, guide);
  if (harness.sentAtStart === sentAsLine) return estimateTokens(line);
  const description = MCP_SERVER_DESCRIPTIONS.get(server.name) ?? '';
  return estimateTokens(line + harness.sentAtStart(server, description));
}

function serverInfo({ owner, server, loads, fixed }: FoundServer): McpServerInfo {
  const { name, label, plugin, status, origin, serverType, url, error, requiresAuth, tools } =
    server;
  const scope = server.project ? 'project' : 'user';
  return {
    name,
    ...(label ? { label } : {}),
    ...(plugin ? { plugin } : {}),
    status,
    origin,
    owner,
    source: owner === 'droidex' ? 'builtin' : scope,
    ...(server.project ? { project: server.project } : {}),
    isManaged: false,
    ...(serverType ? { serverType } : {}),
    ...(url && URL.canParse(url) ? { host: new URL(url).hostname } : {}),
    ...(error ? { error } : {}),
    ...(requiresAuth ? { requiresAuth } : {}),
    ...(tools ? { tools, toolCount: tools.length } : {}),
    ...(fixed ? { fixed } : {}),
    loads: loads.map((load) => serverLoad(owner, server, load)),
  };
}

function serverLoad(
  owner: McpServerOwner,
  { name, plugin, project, status, fixed }: ListedMcpServer,
  { harness, startTokens, measured, note }: FoundServer['loads'][number],
): McpServerLoad {
  const isOffInHarness = status === 'disabled';
  const definedBy = harnessNames[owner === 'shared' ? 'droid' : harness];
  const reason = isOffInHarness ? `Turned off in ${definedBy}’s own settings.` : fixed;
  const isOn = fixed !== undefined || !mcpSwitches.isOff({ owner, harness, name, plugin, project });
  return {
    harness,
    // A connector out of reach for now is still given to chats, and says so when it is used.
    enabled: (status !== 'failed' || owner === 'connector') && !isOffInHarness && isOn,
    ...(startTokens === undefined ? {} : { startTokens }),
    ...(measured ? { measured } : {}),
    ...(reason ? { fixed: reason } : {}),
    ...(note ? { note } : {}),
  };
}
