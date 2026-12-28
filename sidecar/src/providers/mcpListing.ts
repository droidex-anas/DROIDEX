import { homedir } from 'node:os';
import type { McpServerInfo, McpServerStatus, McpServerType } from '@droidex/protocol';

/** A server a harness loads into its chats, as that harness reports it. */
export interface ListedMcpServer {
  /** As the harness names it, which is how it is switched off. */
  name: string;
  project?: string;
  /** Also supplied by DROIDEX to every harness taking shared servers. */
  shared?: boolean;
  /** Private equality key. Never included in a catalog or written to disk. */
  connection?: string;
  /** What to call it, where the name also says the plugin or account it is from. */
  label?: string;
  plugin?: string;
  status: McpServerStatus;
  /** Where the user would find it. */
  origin: string;
  serverType?: McpServerType;
  /** Where a remote one lives, without the query: that part can hold a key. */
  url?: string;
  error?: string;
  requiresAuth?: boolean;
  /** The connector every chat gets in its place. */
  connector?: McpServerInfo['connector'];
  tools?: { name: string; description?: string; asksFirst?: boolean }[];
  /** The tools in full, where known: what a harness that defers none of them sends. */
  definitions?: string;
  startTokens?: number;
  /** The harness counted the tokens; otherwise they are an estimate. */
  measured?: boolean;
  /** Why this harness gives DROIDEX no way to leave it out of a chat. */
  fixed?: string;
}

/**
 * All DROIDEX needs to know of a harness to list its MCP servers, count what they
 * cost and switch them. `mcpHarnesses` holds one for every harness; nothing else
 * tells harnesses apart.
 *
 * DROIDEX leaves its own servers and the shared ones out of a chat before the
 * harness sees them. Only the servers a harness loads by itself are its
 * adapter's to leave out: it opens each chat without `mcpSwitches.offFor(kind)`,
 * and one it cannot leave out is listed with the reason in `fixed`.
 */
export interface HarnessMcp {
  /**
   * The servers its chats load by themselves in this folder. It only reads, and
   * gives undefined when the harness is not installed.
   */
  list: (
    cwd: string | undefined,
    signal: AbortSignal,
  ) => ListedMcpServer[] | undefined | Promise<ListedMcpServer[] | undefined>;
  /** What a chat is sent of a server before the model asks for its tools. */
  sentAtStart: (server: ListedMcpServer, about: string) => string;
  /** The servers of Droid's settings its chats can be given, by how they are reached. */
  sharedTransports: readonly McpServerType[];
  /** What to know about how it loads its servers. */
  note?: string;
  /** The harness restores its original in-app tool declarations on resume. */
  ownNewChatsOnly?: boolean;
}

export const EVERY_TRANSPORT = ['stdio', 'http', 'sse'] as const;

/** For a harness that names a server on one line, with what the server says of itself. */
export const sentAsLine: HarnessMcp['sentAtStart'] = ({ name }, about) => `- ${name}: ${about}\n`;

/** English runs at about four characters a token on every model DROIDEX offers. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export function addressOf(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const { protocol, origin, pathname } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') return undefined;
  return `${origin}${pathname}`;
}

export const homeRelative = (path: string) =>
  path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path;

/** Tools written out in full, as a harness that defers none of them sends them. */
export const definitionsOf = (
  tools: readonly { name: string; description?: string; inputSchema?: unknown }[],
) =>
  tools
    .map(({ name, description, inputSchema }) =>
      JSON.stringify({ name, description, parameters: inputSchema }),
    )
    .join('\n');
