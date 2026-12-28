import type { ProviderKind } from './harnesses.js';
import type { SkillCatalog } from './skills.js';

export type McpServerType = 'http' | 'sse' | 'stdio';

export type McpServerStatus =
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'failed'
  | 'disabled'
  /** The harness lists the server without connecting to it. */
  | 'unchecked';

export type McpServerSource =
  | 'org'
  | 'runtime'
  | 'user'
  | 'project'
  | 'folder'
  | 'dynamic'
  | 'builtin';

export interface McpServerInfo {
  name: string;
  status: McpServerStatus;
  source: McpServerSource;
  isManaged: boolean;
  serverType?: McpServerType;
  // Host of the configured HTTP/SSE endpoint, so the UI can show the server's
  // site icon. Only the host travels: never the URL's path, headers, or tokens.
  host?: string;
  error?: string;
  toolCount?: number;
  hasAuthTokens?: boolean;
  /** It wants the user to sign in, and DROIDEX is not. */
  requiresAuth?: boolean;
  /** The rest is set only in an overview: a listing of every harness's servers. */
  owner?: McpServerOwner;
  /** The defining project, when a switch is local to a project. */
  project?: string;
  /** The connector every chat gets in place of this added server. */
  connector?: { name: string; label: string };
  /** Equal only for verified matching connections within this catalog. */
  connectionId?: number;
  /** What to call it, where its name also says the plugin or account it is from. */
  label?: string;
  /** Where the server is defined: a settings file, a plugin or a connector. */
  origin?: string;
  /** The plugin it comes from, for a harness that addresses its servers by plugin. */
  plugin?: string;
  tools?: { name: string; description?: string; asksFirst?: boolean }[];
  /** The harnesses whose chats get it. */
  loads?: McpServerLoad[];
}

/** Built in, a service connected in DROIDEX, shared from Droid settings, or native to a harness. */
export type McpServerOwner = 'droidex' | 'connector' | 'shared' | ProviderKind;

/** One server in one harness's chats. */
export interface McpServerLoad {
  harness: ProviderKind;
  enabled: boolean;
  /** Tokens it adds to a chat before the first message. Absent while unknown. */
  startTokens?: number;
  /** The harness counted `startTokens` itself; otherwise DROIDEX estimated them. */
  measured?: boolean;
  /** Why it has no switch here. */
  fixed?: string;
  /** What switching it here does differently. */
  note?: string;
}

/** How far the listing of one owner's servers has come. */
export interface McpServerGroup {
  owner: McpServerOwner;
  state: 'loading' | 'ready' | 'missing' | 'failed';
  message?: string;
  /** What to know about how this harness loads its servers. */
  note?: string;
}

/** A server in one harness's chats, as a switch names it. */
export interface McpSwitchTarget {
  owner: McpServerOwner;
  project?: string;
  harness: ProviderKind;
  name: string;
  plugin?: string;
}

export interface McpToolInfo {
  serverName: string;
  name: string;
  description?: string;
  isEnabled: boolean;
  isReadOnly?: boolean;
}

export interface McpStatusSummary {
  total: number;
  connected: number;
  connecting: number;
  failed: number;
  disabled?: number;
}

export type McpServerInput =
  | {
      name: string;
      serverType: 'http' | 'sse';
      url: string;
      headers?: Record<string, string>;
    }
  | {
      name: string;
      serverType: 'stdio';
      command: string;
      args?: string[];
      env?: Record<string, string>;
    };

/** The services DROIDEX knows by name. Any other is connected by its MCP address. */
export const CONNECTOR_PRESETS = [
  { id: 'notion', name: 'Notion', host: 'notion.so' },
  { id: 'linear', name: 'Linear', host: 'linear.app' },
  { id: 'gmail', name: 'Gmail', host: 'mail.google.com' },
] as const;
export type ConnectorPreset = (typeof CONNECTOR_PRESETS)[number]['id'];

/** An OAuth app the user registered with the service. */
export interface ConnectorClient {
  id: string;
  secret?: string;
}

/** What a connector's MCP server and its switches are called. */
export const connectorServerName = (slug: string): string => `droidex-${slug}`;

export type ConnectorInput =
  | { preset: ConnectorPreset; client?: ConnectorClient }
  | { name: string; url: string; headers?: Record<string, string>; client?: ConnectorClient };

interface McpRequest {
  requestId: string;
  cwd?: string;
}

/**
 * Skills are the other thing a harness loads into a chat, so they share the
 * servers' commands. Each is answered with a catalog that has only `skills`.
 */
export type SkillCommand =
  | (McpRequest & { type: 'mcp.list'; skills: true })
  /**
   * Copies the skill in this folder to `~/.agents/skills`, if it is still the copy
   * listed with this id. It never replaces one there.
   */
  | (McpRequest & { type: 'mcp.add'; skillPath: string; copyId: string })
  /** Which harnesses' DROIDEX chats get the skill. No harness's own settings change. */
  | (McpRequest & {
      type: 'mcp.toggle';
      skillName: string;
      harnesses: ProviderKind[];
      enabled: boolean;
    });

/** Every command but a list that says otherwise is answered with an overview. */
export type McpClientCommand =
  | SkillCommand
  /**
   * Droid's own catalog, or an `overview` of every harness's servers. `refresh`
   * asks the harnesses again instead of repeating their last answer.
   */
  | (McpRequest & { type: 'mcp.list'; overview?: boolean; refresh?: boolean })
  /**
   * The services to tag in a prompt: the connectors and added servers of this chat, or of
   * a new one on this harness. One that is `disconnected` or `failed` has to be prepared
   * first. Answered with a catalog of them alone, and with another once added servers not
   * heard from yet have said whether they want a sign-in.
   */
  | (McpRequest & { type: 'mcp.list'; taggableFor: ProviderKind; appSessionId?: string })
  /**
   * Has this chat able to use one of those services: it waits for the user to sign in where
   * that is needed, and an open chat reopens on its next message. Answered with a catalog of
   * that service alone, or of nothing when only a new chat can have it.
   */
  | (McpRequest & {
      type: 'mcp.prepare';
      serverName: string;
      owner: 'connector' | 'shared';
      taggableFor: ProviderKind;
      appSessionId?: string;
    })
  | (McpRequest & { type: 'mcp.add'; server: McpServerInput })
  /** Connects a service. It answers once the user has signed in, or with why they did not. */
  | (McpRequest & { type: 'mcp.add'; connector: ConnectorInput })
  | (McpRequest & { type: 'mcp.remove'; serverName: string; owner?: 'connector' })
  /** Which servers DROIDEX's chats get. No harness's own settings change. */
  | (McpRequest & {
      type: 'mcp.toggle';
      enabled: boolean;
      targets: McpSwitchTarget[];
      /** Also reopen every open chat on its next message, with its history. */
      restartOpenChats?: boolean;
    })
  | (McpRequest & {
      type: 'mcp.authenticate';
      serverName: string;
      /** Signs DROIDEX in, for every harness. Without it, only Droid is signed in. */
      owner?: 'connector' | 'shared';
      /** Stops waiting for the sign-in this connector has open in the browser. */
      cancel?: true;
    });

export type McpServerEvent =
  | {
      type: 'mcp.authRequested';
      requestId: string;
      providerSessionId?: string;
      serverName?: string;
      authUrl?: string;
      message?: string;
    }
  | {
      type: 'mcp.catalog';
      requestId: string;
      cwd?: string;
      servers: McpServerInfo[];
      tools: McpToolInfo[];
      summary: McpStatusSummary;
      /** Set for an overview, which arrives whole each time another harness answers. */
      groups?: McpServerGroup[];
      /** Open chats still running with the servers as they were before a switch changed. */
      chatsBehind?: number;
      /** How many of those chats are already scheduled to reopen. */
      chatsPendingRestart?: number;
      /** The answer to a `SkillCommand`, which lists no servers. */
      skills?: SkillCatalog;
    }
  | { type: 'mcp.error'; requestId: string; message: string };
