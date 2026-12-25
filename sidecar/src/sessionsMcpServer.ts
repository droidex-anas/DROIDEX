import type { PrWatchService } from './pullRequests/PrWatchService.js';
import { prWatchTools } from './pullRequests/prWatchTools.js';
import type { DroidTool } from '@factory/droid-sdk/node';
import { PROVIDER_KINDS } from '@droidex/protocol';
import { z } from 'zod';
import { RawArgsMcpServer, sessionTool } from './mcpToolUtils.js';
import type { HarnessLimits } from './providers/harnessLimits.js';
import { outsideRunInput } from './secrets/secretRunner.js';
import {
  secretTools,
  secretToolsFor,
  type SecretScope,
  type SecretToolsHost,
} from './secrets/secretTools.js';
import { SESSIONS_MCP_SERVER_NAME } from './sessionsMcpPolicy.js';
import type { OutsideCaller } from './sidebar/sessionCaller.js';
import { outsideSessionStartTool, sessionStartTool } from './sidebar/sessionStartTool.js';
import { sidebarHistoryTools, sidebarTools } from './sidebar/sidebarMcpTools.js';
import { worktreeTools, type WorktreeHost } from './sidebar/worktreeTools.js';
import type { SidebarSessions } from './sidebar/SidebarSessions.js';
import type { SpawnedChats } from './sidebar/spawnedChats.js';
import { botTaskTools, taskTools, type TaskSuggester } from './suggestions/tasks/taskTools.js';

function checkLimitsTool(limits: HarnessLimits) {
  return sessionTool(
    'check_limits',
    'Check sign-in, usage windows and reset times for one or all harnesses, including each enabled Droid login.',
    z.object({ harness: z.enum(PROVIDER_KINDS).optional() }),
    ({ harness }) => limits.read(harness),
  );
}

/** What an agent outside DROIDEX gets on /sessions, acting as that agent: no secret tools. */
export function outsideSessionTools(
  caller: OutsideCaller,
  sidebar: SidebarSessions,
  chats: SpawnedChats,
  limits: HarnessLimits,
  watches?: PrWatchService,
): DroidTool[] {
  return [
    outsideSessionStartTool(caller, chats),
    checkLimitsTool(limits),
    ...sidebarTools(() => caller, sidebar),
    ...(watches ? prWatchTools(() => caller, sidebar, watches) : []),
  ];
}

// One server carries every tool that manages other chats: each in-app server
// opens a listener of its own for every session, so a second server would cost
// one more per chat.
export function createSessionsMcpServer(
  appSessionIdForTool: () => string | undefined,
  sidebar: SidebarSessions,
  chats: SpawnedChats,
  limits: HarnessLimits,
  secrets: SecretToolsHost,
  watches?: PrWatchService,
  /** Absent when the user wants no suggested tasks here. */
  tasks?: TaskSuggester,
) {
  const appSessionId = () => {
    const id = appSessionIdForTool();
    if (!id) throw new Error('DROIDEX session tools are not attached to a live session yet.');
    return id;
  };

  return sessionsServer([
    sessionStartTool(appSessionId, chats),
    checkLimitsTool(limits),
    ...sidebarTools(appSessionId, sidebar),
    ...(watches ? prWatchTools(appSessionId, sidebar, watches) : []),
    ...secretTools(appSessionId, secrets),
    ...(tasks ? taskTools(appSessionId, tasks) : []),
  ]);
}

/**
 * What Bot itself gets of the user's chats: all of what they say, with the
 * sidebar and the Git worktrees to manage. It starts agents with its own
 * chat_start, which keeps to the accounts the user gave it.
 */
export function createBotSessionsMcpServer(
  appSessionId: () => string,
  app: {
    sidebar: SidebarSessions;
    limits: HarnessLimits;
    worktrees: WorktreeHost;
    secrets: Pick<SecretToolsHost, 'channel'> & { scope: () => SecretScope };
    tasks: TaskSuggester;
  },
  sent: (id: string) => Promise<unknown>,
) {
  return sessionsServer([
    checkLimitsTool(app.limits),
    ...sidebarTools(appSessionId, app.sidebar, sent),
    ...sidebarHistoryTools(appSessionId, app.sidebar),
    ...worktreeTools(app.worktrees),
    ...secretToolsFor(app.secrets.scope, app.secrets.channel, outsideRunInput),
    ...botTaskTools(appSessionId, app.tasks),
  ]);
}

function sessionsServer(tools: DroidTool[]) {
  return new RawArgsMcpServer(
    { name: SESSIONS_MCP_SERVER_NAME, version: '1.0.0', tools },
    (toolName) => `No DROIDEX session tool is named ${toolName}.`,
  );
}
