import { homedir } from 'node:os';
import type { McpServerStatus, McpServerType } from '@droidex/protocol';

/** A server a harness loads into its chats, as that harness reports it. */
export interface ListedMcpServer {
  /** As the harness names it, which is how it is switched off. */
  name: string;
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
  tools?: { name: string; description?: string }[];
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
  list: (cwd: string, signal: AbortSignal) => Promise<ListedMcpServer[] | undefined>;
  /** What a chat is sent of a server before the model asks for its tools. */
  sentAtStart: (server: ListedMcpServer, about: string) => string;
  /** Its chats get the servers of Droid's settings. */
  takesShared: boolean;
  /** What to know about how it loads its servers. */
  note?: string;
  /** What switching one of DROIDEX's own servers does differently in its chats. */
  ownNote?: string;
}

/** For a harness that names a server on one line, with what the server says of itself. */
export const sentAsLine: HarnessMcp['sentAtStart'] = ({ name }, about) => `- ${name}: ${about}\n`;

/** English runs at about four characters a token on every model DROIDEX offers. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export function addressOf(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname}`;
}

export const homeRelative = (path: string) =>
  path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path;

const SETTLE_POLL_MS = 300;
const SETTLE_LIMIT_MS = 15_000;

/** Reads until every server has connected or failed, or gives what there is by the limit. */
export async function readSettled<T>(
  read: () => Promise<T>,
  isSettled: (value: T) => boolean,
  signal: AbortSignal,
  limitMs = SETTLE_LIMIT_MS,
): Promise<T> {
  const limit = Date.now() + limitMs;
  for (;;) {
    const value = await read();
    if (isSettled(value) || Date.now() >= limit) return value;
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
    signal.throwIfAborted();
  }
}

/** Tools written out in full, as a harness that defers none of them sends them. */
export const definitionsOf = (
  tools: readonly { name: string; description?: string; inputSchema?: unknown }[],
) =>
  tools
    .map(({ name, description, inputSchema }) =>
      JSON.stringify({ name, description, parameters: inputSchema }),
    )
    .join('\n');
