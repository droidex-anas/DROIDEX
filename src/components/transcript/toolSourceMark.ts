import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';

import { bridge } from '../../lib/bridge';
import { listMcpServers } from '../../lib/commands';
import { describeLink, type LinkPresentation } from '../../lib/linkPresentation';
import type { McpServerInfo } from '@droidex/protocol';

// The mark a tool row wears for the MCP server the tool came from.
//
// A server publishes no icon of its own: neither the Droid catalog the sidecar
// mirrors nor the SDK's server info carries one, and DROIDEX has no plugin
// registry to take one from. What a server does declare is where it lives, so
// an HTTP/SSE server is recognised by the favicon of its host, and everything
// else keeps the written-out source name the row already shows.
//
// Reading a catalog costs the sidecar a Droid session, so it is asked for once
// per workspace, when a row first has a source to mark, and kept here. Resolving
// a source is then a map lookup, memoised per source string, so rendering a
// transcript never asks.

const hostsBySource = new Map<string, string>();
const marks = new Map<string, LinkPresentation | null>();
const listeners = new Set<() => void>();
// The workspace of the feed on screen, and the catalog last asked for.
let feedCwd: string | undefined;
let requested: { id: string; cwd: string | undefined } | null = null;
// A server can also change in a config file, which nothing reports, so a kept
// catalog is read again after a while.
const CATALOG_MAX_AGE_MS = 10 * 60_000;
const catalogs = new Map<
  string | undefined,
  { servers: readonly McpServerInfo[]; readAt: number }
>();
let rowsWithSource = 0;

// Rows see the readable form of `mcp__<server>__<tool>` that `humanizeToolName`
// produces, so server names are matched in that form rather than raw.
// Services whose mark is known by name alone.
const KNOWN_HOSTS: readonly [name: string, host: string][] = [['github', 'github.com']];

function knownHost(key: string): string | undefined {
  // The service names the server ("github", "github mcp"), not merely appears
  // in its name ("not github").
  const [first] = key.split(' ');
  return KNOWN_HOSTS.find(([name]) => first === name)?.[1];
}

function sourceKey(name: string): string {
  return name.replace(/[_-]+/g, ' ').trim().toLowerCase();
}

// The one way hosts get in here. Servers a catalog leaves out keep whatever it
// said about them last, so a project-scoped catalog never blanks a user one.
export function recordMcpCatalog(servers: readonly McpServerInfo[]): void {
  let changed = false;
  for (const server of servers) {
    const key = sourceKey(server.name);
    if (!server.host) {
      // An explicit hostless report (the same server running over stdio here)
      // clears the cached host; a server the catalog omits keeps its own.
      if (hostsBySource.delete(key)) changed = true;
      continue;
    }
    if (hostsBySource.get(key) === server.host) continue;
    hostsBySource.set(key, server.host);
    changed = true;
  }
  if (!changed) return;
  marks.clear();
  for (const listener of listeners) listener();
}

function requestCatalog(): void {
  if (requested === null) {
    // Every catalog counts, including the ones the MCP settings screen asks
    // for, so a server added there earns its mark without a second round
    // trip; only an answer to an earlier request of ours is stale.
    bridge.subscribe((event) => {
      if (event.type !== 'mcp.catalog') return;
      if (event.requestId === requested?.id)
        catalogs.set(requested.cwd, { servers: event.servers, readAt: Date.now() });
      else if (event.requestId.startsWith('tool-marks-')) return;
      // The settings screen may have changed a server the kept catalogs list.
      else catalogs.clear();
      recordMcpCatalog(event.servers);
    });
  } else if (requested.cwd === feedCwd) return;
  requested = { id: `tool-marks-${Date.now().toString(36)}`, cwd: feedCwd };
  const kept = catalogs.get(feedCwd);
  if (kept && Date.now() - kept.readAt < CATALOG_MAX_AGE_MS) recordMcpCatalog(kept.servers);
  else listMcpServers(requested.id, feedCwd);
}

/**
 * Keep the catalog in step with the workspace a transcript belongs to: a
 * project-scoped server is only listed for its own cwd, and the same name in
 * another repo may point at another host.
 */
export function useToolMarkCatalog(cwd: string | undefined): void {
  // A layout effect runs before the rows' passive subscriptions, so they ask
  // for this workspace; rows that stay mounted do not subscribe again.
  useLayoutEffect(() => {
    feedCwd = cwd;
  }, [cwd]);
  useEffect(() => {
    if (rowsWithSource > 0) requestCatalog();
  }, [cwd]);
}

export function toolSourceMark(source: string | undefined): LinkPresentation | null {
  if (!source) return null;
  const memoised = marks.get(source);
  if (memoised !== undefined) return memoised;
  const key = sourceKey(source);
  // Metadata first; a server without a configured host (a stdio install of a
  // well-known service) is still recognised by its name.
  const host = hostsBySource.get(key) ?? knownHost(key);
  // A host is shown the way a link to it would be, so a GitHub server wears the
  // bundled octocat and every other site wears its favicon.
  const mark = host ? describeLink(`https://${host}/`) : null;
  marks.set(source, mark);
  return mark;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// A row with no MCP source has no mark to wait for, and must not make the app
// ask for a catalog it would never read. A row outside any feed (a preview)
// asks for the user-level catalog.
function subscribeAndRequestCatalog(listener: () => void): () => void {
  rowsWithSource += 1;
  requestCatalog();
  const unsubscribe = subscribe(listener);
  return () => {
    rowsWithSource -= 1;
    unsubscribe();
  };
}

export function useToolSourceMark(source: string | undefined): LinkPresentation | null {
  const read = () => toolSourceMark(source);
  // The cache is a plain module value, so a transcript rendered to a string
  // reads exactly what a mounted one does.
  return useSyncExternalStore(source ? subscribeAndRequestCatalog : subscribe, read, read);
}
