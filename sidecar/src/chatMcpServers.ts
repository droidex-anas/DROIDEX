import type { ProviderKind, SessionPurpose } from '@droidex/protocol';

import { normalizeMcpServerName } from './automations/permissionPolicy.js';
import { CANVAS_MCP_SERVER_NAME } from './canvas/canvasMcpNames.js';
import { LIBRARY_MCP_SERVER_NAME } from './library/libraryMcpPolicy.js';
import { sharedServersOff } from './providers/droid/droidOff.js';
import { mcpSwitches } from './mcpSwitches.js';
import { PROJECT_MCP_SERVER_NAME } from './projects/projectMcpPolicy.js';
import { mcpHarnesses } from './providers/mcpHarnesses.js';
import { requireProviderKind } from './providers/providerKind.js';
import type {
  LiveSession,
  SessionLifecycleDependencies,
  StartedLocalMcpResources,
} from './SessionLifecycle.js';
import { SESSIONS_MCP_SERVER_NAME } from './sessionsMcpPolicy.js';

/**
 * A chat's servers without the ones switched off for its harness, and without
 * Droid's where the harness does not take them. A Bot session keeps its whole
 * set and a Project its own tools, because neither can do its job without them,
 * and a Canvas chat keeps Canvas.
 */
export async function withoutSwitchedOff(
  mcp: StartedLocalMcpResources,
  kind: ProviderKind,
  purpose: SessionPurpose | undefined,
  cwd?: string,
): Promise<StartedLocalMcpResources> {
  if (mcp.botTools) return mcp;
  const isOn = ({ name }: { name: string }) => {
    const own = normalizeMcpServerName(name);
    if (own === PROJECT_MCP_SERVER_NAME) return true;
    if (own === CANVAS_MCP_SERVER_NAME && purpose === 'design') return true;
    return !mcpSwitches.isOff({ owner: 'droidex', harness: kind, name });
  };
  const names = mcp.ownedMcpServerNames ?? [];
  const { takesShared } = (await mcpHarnesses())[kind];
  const sharedOff = sharedServersOff(kind, cwd);
  const isServerOn = (_: unknown, index: number) =>
    index >= names.length || isOn({ name: names[index] });
  await Promise.all(
    mcp.servers
      .filter((server, index) => !isServerOn(server, index))
      .map((server) => server.close().catch(() => undefined)),
  );
  return {
    ...mcp,
    servers: mcp.servers.filter(isServerOn),
    configs: mcp.configs.filter((config) =>
      names.includes(config.name) ? isOn(config) : takesShared && !sharedOff.has(config.name),
    ),
    ...(mcp.inAppServers ? { inAppServers: mcp.inAppServers.filter(isOn) } : {}),
    ...(mcp.ownedMcpServerNames
      ? { ownedMcpServerNames: names.filter((name) => isOn({ name })) }
      : {}),
    // Outside a Bot session this says when to suggest a task, with the chats server's tool.
    ...(isOn({ name: SESSIONS_MCP_SERVER_NAME }) ? {} : { guidance: undefined }),
  };
}

/** What the settings page needs of the running chats. */
export interface OpenChats {
  /** The servers DROIDEX itself gives an ordinary chat, and what it says of them. */
  ownServers(
    cwd: string | undefined,
  ): Promise<Pick<StartedLocalMcpResources, 'inAppServers' | 'guidance'>>;
  /** How many open chats run with servers that were switched since they opened. */
  behind(): { chatsBehind: number; chatsPendingRestart: number };
  /** Has those chats reopen, with their history, on their next message. */
  restartBehind(): void;
  /** What an open chat was given. Nothing for one whose next message opens it anew. */
  serversOf(appSessionId: string): ChatServers | undefined;
}

export interface ChatServers {
  names: readonly string[];
  /** The ones its harness could not start. */
  failed: readonly string[];
}

export function openChats(
  liveSessions: () => readonly LiveSession[],
  startLocalMcpServers: SessionLifecycleDependencies['startLocalMcpServers'],
): OpenChats {
  const chatsBehind = () =>
    liveSessions().filter(
      ({ summary, mcpChange }) =>
        !summary.botTools &&
        mcpChange !== undefined &&
        mcpChange < mcpSwitches.changesTo(requireProviderKind(summary.provider), summary.cwd),
    );
  return {
    // Codex takes these in-app, so listing them opens no listener.
    ownServers: (cwd) => startLocalMcpServers({ id: '', isCurrent: () => false }, 'codex', cwd),
    behind: () => {
      const chats = chatsBehind();
      return {
        chatsBehind: chats.length,
        chatsPendingRestart: chats.filter((chat) => chat.restartBeforeNextTurn).length,
      };
    },
    restartBehind: () => {
      for (const chat of chatsBehind()) chat.restartBeforeNextTurn = true;
    },
    serversOf: (appSessionId) => {
      const chat = liveSessions().find(({ summary }) => summary.appSessionId === appSessionId);
      if (!chat || chat.restartBeforeNextTurn) return undefined;
      const { connectors, mcpConfigs, summary } = chat;
      return {
        // A connector is not among the configs of a harness that takes it in-app.
        names: [...(connectors?.names ?? []), ...mcpConfigs.map(({ name }) => name)],
        failed: summary.failedMcpServers ?? [],
      };
    },
  };
}

/**
 * The Library's memory header names its tools, so a chat without them gets no header.
 * The rest is the user's own choice and stays, such as keeping to no memory but the Library's.
 */
export function withoutUnusableMemory<T extends { systemPromptAppend?: string }>(
  kind: ProviderKind,
  context: T | undefined,
): T | undefined {
  const isOff = mcpSwitches.isOff({
    owner: 'droidex',
    harness: kind,
    name: LIBRARY_MCP_SERVER_NAME,
  });
  return isOff && context ? { ...context, systemPromptAppend: undefined } : context;
}

/** The design system note asks for a Canvas tool, so it goes with Canvas. */
export const hasCanvas = (kind: ProviderKind, purpose: SessionPurpose | undefined) =>
  purpose === 'design' ||
  !mcpSwitches.isOff({ owner: 'droidex', harness: kind, name: CANVAS_MCP_SERVER_NAME });
