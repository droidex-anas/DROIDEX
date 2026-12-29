import {
  McpAuthRequiredNotificationSchema,
  type McpServerConfig,
  type McpServerStatusInfo,
  type McpStatusSummary as FactoryMcpStatusSummary,
  type McpToolInfo as FactoryMcpToolInfo,
} from '@factory/droid-sdk';

import type { McpConfiguration } from './DroidMcpConfiguration.js';
import type { FactorySession } from './DroidRuntime.js';
import {
  PROVIDER_KINDS,
  type ClientCommand,
  type McpServerInfo,
  type McpStatusSummary,
  type McpToolInfo,
  type ServerEvent,
  type SkillCommand,
} from '@droidex/protocol';
import type { OpenChats } from './chatMcpServers.js';
import { connectors } from './connectors/Connectors.js';
import { isChatServer, sharedServers } from './connectors/sharedServers.js';
import { readFactoryMcpServers } from './FactoryMcpConfig.js';
import { errMsg } from './errors.js';
import { McpOverview } from './McpOverview.js';
import { mcpSwitches } from './mcpSwitches.js';

type McpCommand = Extract<ClientCommand, { type: `mcp.${string}` }>;
type Emit = (event: ServerEvent) => void;
const MCP_SETTLE_POLL_MS = 250;
const MCP_SETTLE_ATTEMPTS = 40;

const wait = (delayMs: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });

export class McpSettings {
  private readonly overview: McpOverview;

  constructor(
    private readonly createSession: (cwd?: string) => Promise<FactorySession>,
    private readonly loadConfiguredServers: (cwd?: string) => McpServerConfig[],
    private readonly configuration: McpConfiguration,
    private readonly emit: Emit,
    private readonly chats: OpenChats,
  ) {
    this.overview = new McpOverview(emit, chats);
  }

  async handle(command: McpCommand): Promise<void> {
    let session: FactorySession | undefined;
    let unsubscribe: (() => void) | undefined;
    const { requestId, cwd } = command;
    try {
      if ('skills' in command || 'skillName' in command || 'skillPath' in command) {
        const { handleSkillCommand } = await import('./skills/SkillSettings.js');
        await handleSkillCommand(command, this.emit);
        return;
      }
      if (command.type === 'mcp.toggle') {
        const { targets, enabled, restartOpenChats } = command;
        if (targets.length)
          await mcpSwitches.set(this.overview.resolveTargets(targets, cwd), enabled);
        if (restartOpenChats) this.chats.restartBehind();
        await this.overview.list(requestId, cwd);
        return;
      }
      if (command.type === 'mcp.list') {
        if ('taggableFor' in command) {
          const { taggableFor: harness, appSessionId } = command;
          const taggable = await this.taggable();
          const chat = { harness, cwd, appSessionId };
          // What is known already shows at once, and the rest as soon as it is.
          const { servers, isComplete } = await taggable.list(chat, 0);
          this.emitServers(requestId, servers);
          if (!isComplete) this.emitServers(requestId, (await taggable.list(chat)).servers);
        } else if (command.overview) await this.overview.list(requestId, cwd, command.refresh);
        else await this.listDroidCatalog(requestId, cwd);
        return;
      }
      if (command.type === 'mcp.prepare') {
        const { serverName, owner, taggableFor: harness, appSessionId } = command;
        const server = await (
          await this.taggable()
        ).prepare(
          { name: serverName, owner },
          { harness, cwd, appSessionId },
          this.openUrl(requestId),
          async () => {
            await this.overview.noteConnectorsChanged();
            await this.overview.listConnectors();
          },
        );
        this.emitServers(requestId, server ? [server] : []);
        return;
      }
      if ('connector' in command || ('owner' in command && command.owner)) {
        await this.changeConnector(command);
        return;
      }
      if (command.type === 'mcp.add') await this.configuration.add(command.server, cwd);
      if (command.type === 'mcp.remove') {
        const userServer = readFactoryMcpServers(cwd).servers.some(
          ({ config, project }) => !project && config.name === command.serverName,
        );
        if (!userServer) throw new Error('Only servers from your user settings can be removed.');
        await this.configuration.remove(command.serverName, cwd);
      }
      if (command.type === 'mcp.authenticate') {
        session = await this.createSession(cwd);
        unsubscribe = session.onNotification((notification) => {
          const parsed = McpAuthRequiredNotificationSchema.safeParse(notification);
          if (!parsed.success) return;
          this.emit({
            type: 'mcp.authRequested',
            requestId,
            providerSessionId: session?.sessionId,
            serverName: parsed.data.serverName,
            authUrl: parsed.data.authUrl,
            message: parsed.data.message,
          });
        });
        await session.authenticateMcpServer({ serverName: requireName(command.serverName) });
      }
      await this.overview.list(requestId, cwd, true);
    } catch (error) {
      this.emit({ type: 'mcp.error', requestId, message: errMsg(error) });
    } finally {
      unsubscribe?.();
      await session?.close().catch(() => undefined);
    }
  }

  private async taggable() {
    const { TaggableServers } = await import('./taggableServers.js');
    return new TaggableServers(this.chats);
  }

  private openUrl(requestId: string) {
    return (authUrl: string, serverName: string) => {
      this.emit({ type: 'mcp.authRequested', requestId, serverName, authUrl });
    };
  }

  private emitServers(requestId: string, servers: McpServerInfo[]): void {
    const count = (status: McpServerInfo['status']) =>
      servers.filter((server) => server.status === status).length;
    this.emit({
      type: 'mcp.catalog',
      requestId,
      servers,
      tools: [],
      summary: {
        total: servers.length,
        connected: count('connected'),
        connecting: count('connecting'),
        failed: count('failed'),
      },
    });
  }

  /** A sign-in can take minutes, so the page may have been left and opened again since. */
  private async changeConnector(
    command: Exclude<
      McpCommand,
      SkillCommand | { type: 'mcp.list' | 'mcp.toggle' | 'mcp.prepare' } | { server: unknown }
    >,
  ): Promise<void> {
    const { requestId, cwd } = command;
    const openUrl = this.openUrl(requestId);
    try {
      if (command.type === 'mcp.add') {
        await connectors.add(command.connector, openUrl);
      } else if (command.type === 'mcp.remove') {
        await connectors.remove(command.serverName);
        // Connected again, it starts out on.
        await mcpSwitches.set(
          PROVIDER_KINDS.map((harness) => ({
            owner: 'connector',
            harness,
            name: command.serverName,
          })),
          true,
        );
      } else if (command.cancel) {
        connectors.cancelSignIn(command.serverName);
      } else if (command.owner === 'shared') {
        const config = this.loadConfiguredServers(cwd).find(
          (server) => server.name === command.serverName && isChatServer(server),
        );
        if (!config || !('url' in config))
          throw new Error(`${command.serverName} is no longer among your added servers.`);
        await sharedServers.connect(config, cwd, openUrl);
      } else {
        await connectors.signIn(command.serverName, openUrl);
      }
      if (command.type !== 'mcp.authenticate' || !command.cancel)
        await this.overview.noteConnectorsChanged();
    } finally {
      await this.overview.listConnectors();
    }
    // Its own list is the answer that it worked, so a failure must send none.
    this.overview.publish(requestId);
  }

  private async listDroidCatalog(requestId: string, cwd: string | undefined): Promise<void> {
    const session = await this.createSession(cwd);
    try {
      // The Droid catalog reports what a server is, not where it lives; the
      // configuration the same session was started with holds the endpoints.
      const hosts = configuredHosts(this.loadConfiguredServers(cwd));
      if (await this.emitCatalog(session, requestId, cwd, hosts))
        await this.emitSettledCatalog(session, requestId, cwd, hosts);
    } finally {
      await session.close().catch(() => undefined);
    }
  }

  private async emitCatalog(
    session: FactorySession,
    requestId: string,
    cwd: string | undefined,
    hosts: ReadonlyMap<string, string>,
  ): Promise<boolean> {
    const [serverResult, toolResult] = await Promise.all([
      session.listMcpServers(),
      session.listMcpTools(),
    ]);
    this.emitCatalogResult(serverResult, toolResult, requestId, cwd, hosts);
    return (
      serverResult.summary.connecting > 0 ||
      (serverResult.summary.connected > 0 && toolResult.tools.length === 0)
    );
  }

  private async emitSettledCatalog(
    session: FactorySession,
    requestId: string,
    cwd: string | undefined,
    hosts: ReadonlyMap<string, string>,
  ): Promise<void> {
    let connectedWithoutTools = 0;
    for (let attempt = 0; attempt < MCP_SETTLE_ATTEMPTS; attempt += 1) {
      await wait(MCP_SETTLE_POLL_MS);
      const serverResult = await session.listMcpServers();
      if (serverResult.summary.connecting > 0) continue;
      const toolResult = await session.listMcpTools();
      if (
        serverResult.summary.connected > 0 &&
        toolResult.tools.length === 0 &&
        connectedWithoutTools < 4
      ) {
        connectedWithoutTools += 1;
        continue;
      }
      this.emitCatalogResult(serverResult, toolResult, requestId, cwd, hosts);
      return;
    }
  }

  private emitCatalogResult(
    serverResult: Awaited<ReturnType<FactorySession['listMcpServers']>>,
    toolResult: Awaited<ReturnType<FactorySession['listMcpTools']>>,
    requestId: string,
    cwd: string | undefined,
    hosts: ReadonlyMap<string, string>,
  ): void {
    this.emit({
      type: 'mcp.catalog',
      requestId,
      ...(cwd ? { cwd } : {}),
      servers: serverResult.servers.map((server) => serverInfo(server, hosts.get(server.name))),
      tools: toolResult.tools.map(toolInfo),
      summary: statusSummary(serverResult.summary),
    });
  }
}

function requireName(value: string): string {
  const name = value.trim();
  if (!name) throw new Error('Server name is required.');
  return name;
}

// Hosts of the HTTP/SSE servers, by server name. A stdio server has no
// endpoint, and a URL's path, query, and headers stay in the sidecar.
function configuredHosts(servers: McpServerConfig[]): Map<string, string> {
  const hosts = new Map<string, string>();
  for (const server of servers) {
    if (!('url' in server)) continue;
    try {
      hosts.set(server.name, new URL(server.url).hostname);
    } catch {
      continue;
    }
  }
  return hosts;
}

function serverInfo(server: McpServerStatusInfo, host: string | undefined): McpServerInfo {
  return {
    name: server.name,
    status: server.status,
    source: server.source,
    isManaged: server.isManaged,
    serverType: server.serverType,
    ...(host === undefined ? {} : { host }),
    ...(server.error === undefined ? {} : { error: server.error }),
    ...(server.toolCount === undefined ? {} : { toolCount: server.toolCount }),
    ...(server.hasAuthTokens === undefined ? {} : { hasAuthTokens: server.hasAuthTokens }),
    ...(server.requiresAuth === undefined ? {} : { requiresAuth: server.requiresAuth }),
  };
}

function toolInfo(tool: FactoryMcpToolInfo): McpToolInfo {
  return {
    serverName: tool.serverName,
    name: tool.name,
    isEnabled: tool.isEnabled,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    ...(tool.isReadOnly === undefined ? {} : { isReadOnly: tool.isReadOnly }),
  };
}

function statusSummary(summary: FactoryMcpStatusSummary): McpStatusSummary {
  return {
    total: summary.total,
    connected: summary.connected,
    connecting: summary.connecting,
    failed: summary.failed,
    ...(summary.disabled === undefined ? {} : { disabled: summary.disabled }),
  };
}
