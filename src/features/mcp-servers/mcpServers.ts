import {
  CONNECTOR_PRESETS,
  connectorServerName,
  PROVIDER_KINDS,
  type McpServerGroup,
  type McpServerInfo,
  type McpServerLoad,
  type McpSwitchTarget,
  type ProviderKind,
} from '@droidex/protocol';

import { PROVIDER_LABELS } from '../providers/providerIdentity';

/** What DROIDEX's own servers are called on the page, and what they are for. */
export const OWN_SERVERS: Partial<Record<string, { label: string; about: string }>> = {
  'droidex-canvas': { label: 'Canvas', about: 'Draws and edits your boards' },
  'droidex-browser': { label: 'Browser', about: 'Reads and clicks pages in the DROIDEX browser' },
  'droidex-computer': { label: 'Computer use', about: 'Works in your Mac apps' },
  'droidex-library': { label: 'Library', about: 'Shared memory and saved files' },
  'droidex-automations': { label: 'Automations', about: 'Schedules prompts and tasks' },
  'droidex-sessions': { label: 'Chats', about: 'Starts, reads and messages your other chats' },
  'droidex-project': { label: 'Projects', about: '' },
  'droidex-bot': { label: 'Bot', about: '' },
};

export const isConnector = (server: McpServerInfo) => server.owner === 'connector';

const presetOf = ({ name }: McpServerInfo) =>
  CONNECTOR_PRESETS.find(({ id }) => connectorServerName(id) === name);

export const isPreset = (server: McpServerInfo) => presetOf(server) !== undefined;

/** Whose icon a connector has. A preset's MCP address is not where its icon is. */
export const connectorHost = (server: McpServerInfo): string =>
  presetOf(server)?.host ?? server.host ?? '';

export const isOwn = (server: McpServerInfo) => server.owner === 'droidex';

export const serverLabel = (server: McpServerInfo) =>
  (isOwn(server) ? OWN_SERVERS[server.name]?.label : undefined) ?? server.label ?? server.name;

interface SwitchedLoad extends McpServerLoad {
  server: McpServerInfo;
}

/** Everywhere this server is loaded, in whatever harness defines it. */
export function everywhere(
  servers: readonly McpServerInfo[],
  server: McpServerInfo,
): SwitchedLoad[] {
  return servers
    .filter(
      (other) =>
        other === server ||
        (server.connectionId !== undefined && other.connectionId === server.connectionId),
    )
    .flatMap((other) => (other.loads ?? []).map((load) => ({ ...load, server: other })));
}

export const switchTarget = (
  { name, plugin, owner, project }: McpServerInfo,
  harness: ProviderKind,
): McpSwitchTarget => {
  if (!owner) throw new Error('Missing MCP server owner.');
  return { owner, harness, name, ...(project ? { project } : {}), ...(plugin ? { plugin } : {}) };
};

/** What the servers add to a harness's new chats now, and with nothing switched off. */
export interface StartTokens {
  now: number;
  before: number;
  /** False when a server that is on has a size the harness does not give. */
  isComplete: boolean;
  isBaselineComplete: boolean;
}

export function startTokens(servers: readonly McpServerInfo[], harness: ProviderKind): StartTokens {
  const total: StartTokens = { now: 0, before: 0, isComplete: true, isBaselineComplete: true };
  for (const server of servers)
    for (const load of server.loads ?? []) {
      if (load.harness !== harness || server.status === 'disabled') continue;
      if (load.startTokens === undefined) {
        // One that is not connected adds nothing there is a size for.
        const isLoaded = server.status === 'connected' || server.status === 'unchecked';
        if (isLoaded) total.isBaselineComplete = false;
        if (load.enabled && isLoaded) total.isComplete = false;
        continue;
      }
      total.before += load.startTokens;
      if (load.enabled) total.now += load.startTokens;
    }
  return total;
}

export interface ServerSection {
  id: string;
  title: string;
  description?: string;
  servers: McpServerInfo[];
  isLoading: boolean;
  /** Why the harness could not be asked. */
  problem?: string;
}

// Largest first: that is what someone here is looking for. A switch changes no
// size, so no row moves when it is used.
function bySize(a: McpServerInfo, b: McpServerInfo): number {
  const size = ({ loads = [] }: McpServerInfo) =>
    Math.max(-1, ...loads.map(({ startTokens: tokens = -1 }) => tokens));
  return size(b) - size(a) || serverLabel(a).localeCompare(serverLabel(b));
}

function sharedWith(shared: readonly McpServerInfo[]): string {
  const harnesses = new Set(shared.flatMap(({ loads = [] }) => loads.map((load) => load.harness)));
  harnesses.delete('droid');
  return new Intl.ListFormat('en-GB').format([...harnesses].map((kind) => PROVIDER_LABELS[kind]));
}

export function serverSections(
  servers: readonly McpServerInfo[],
  groups: readonly McpServerGroup[],
): ServerSection[] {
  const owned = groups.find(({ owner }) => owner === 'droidex');
  const shared = servers.filter((server) => server.owner === 'shared');
  const sections: ServerSection[] = [
    {
      id: 'droidex',
      title: 'DROIDEX',
      // Its own come in the order DROIDEX lists them, the locked ones last.
      servers: servers.filter(isOwn).sort((a, b) => Number(!!a.fixed) - Number(!!b.fixed)),
      isLoading: owned?.state === 'loading',
    },
  ];
  if (shared.length)
    sections.push({
      id: 'shared',
      title: 'Added servers',
      description: `From Droid’s settings. DROIDEX also gives them to ${sharedWith(shared)}.`,
      servers: shared.sort(bySize),
      isLoading: false,
    });
  for (const kind of PROVIDER_KINDS) {
    const group = groups.find(({ owner }) => owner === kind);
    const own = servers.filter(({ owner }) => owner === kind);
    if (!group || group.state === 'missing') continue;
    if (group.state === 'ready' && own.length === 0) continue;
    sections.push({
      id: kind,
      title: PROVIDER_LABELS[kind],
      ...(group.note ? { description: group.note } : {}),
      servers: own.sort(bySize),
      isLoading: group.state === 'loading',
      ...(group.state === 'failed' ? { problem: group.message ?? 'It did not answer.' } : {}),
    });
  }
  return sections;
}

const count = new Intl.NumberFormat('en');

/** A size with its mark: ≈ for an estimate, and a + for what is missing from it. */
export function tokenCount(
  tokens: number,
  { measured = false, isComplete = true }: { measured?: boolean; isComplete?: boolean } = {},
): string {
  return `${measured ? '' : '≈ '}${count.format(tokens)}${isComplete ? '' : '+'}`;
}

/** What one server adds, from the harness it costs least in to the one it costs most in. */
export function tokenRange(loads: readonly McpServerLoad[]): string | undefined {
  const sized = loads.filter(({ startTokens: tokens }) => tokens !== undefined);
  const sizes = sized.map(({ startTokens: tokens = 0 }) => tokens);
  if (sizes.length === 0) return undefined;
  const [least, most] = [Math.min(...sizes), Math.max(...sizes)];
  const from = tokenCount(least, { measured: sized.every(({ measured }) => measured) });
  return least === most ? from : `${from} to ${count.format(most)}`;
}
