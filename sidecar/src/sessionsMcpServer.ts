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
import { MODEL_GUIDE } from './sidebar/modelGuide.js';
import type { OutsideCaller } from './sidebar/sessionCaller.js';
import { outsideSessionStartTool, sessionStartTool } from './sidebar/sessionStartTool.js';
import { sidebarHistoryTools, sidebarTools, type BotSends } from './sidebar/sidebarMcpTools.js';
import { worktreeTools, type WorktreeHost } from './sidebar/worktreeTools.js';
import type { SidebarSessions } from './sidebar/SidebarSessions.js';
import type { SpawnedChats } from './sidebar/spawnedChats.js';
import { botTaskTools, taskTools, type TaskSuggester } from './suggestions/tasks/taskTools.js';
import type { TeammateChats } from './teammates/TeammateChats.js';
import {
  botTeammateSaveTool,
  teammateSaveTool,
  type BotTeammatePropose,
} from './teammates/teammateTools.js';

function checkLimitsTool(limits: HarnessLimits, chats?: Pick<SpawnedChats, 'models'>) {
  return sessionTool(
    'check_limits',
    `Check sign-in, usage windows and reset times for one or all harnesses, including each enabled Droid login, with a guide to which model and effort suit a task.${
      chats ? ' With a harness, also list its models and the reasoning levels of each.' : ''
    }`,
    z.object({ harness: z.enum(PROVIDER_KINDS).optional() }),
    async ({ harness }) => {
      const { harnesses } = await limits.read(harness);
      return {
        harnesses:
          harness && chats
            ? await Promise.all(
                harnesses.map(async (row) =>
                  row.signed_in ? { ...row, models: await chats.models(row) } : row,
                ),
              )
            : harnesses,
        modelGuide: MODEL_GUIDE,
      };
    },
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
    checkLimitsTool(limits, chats),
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
  teammates: TeammateChats,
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
    teammateSaveTool(appSessionId, teammates),
    checkLimitsTool(limits, chats),
    ...sidebarTools(appSessionId, sidebar),
    ...(watches ? prWatchTools(appSessionId, sidebar, watches) : []),
    ...secretTools(appSessionId, secrets),
    ...(tasks ? taskTools(appSessionId, tasks) : []),
  ]);
}

/**
 * What Bot itself gets of the user's chats: all of what they say, with the
 * sidebar and the Git worktrees to manage. It starts chats with tools of its
 * own, which keep to the accounts the user gave it.
 */
export function createBotSessionsMcpServer(
  appSessionId: () => string,
  app: {
    sidebar: SidebarSessions;
    teammates: TeammateChats;
    limits: HarnessLimits;
    worktrees: WorktreeHost;
    secrets: Pick<SecretToolsHost, 'channel'> & { scope: () => SecretScope };
    tasks: TaskSuggester;
  },
  sends: BotSends & { isUserTurn: () => boolean; propose: BotTeammatePropose },
) {
  return sessionsServer([
    checkLimitsTool(app.limits),
    ...sidebarTools(appSessionId, app.sidebar, sends),
    ...sidebarHistoryTools(appSessionId, app.sidebar),
    botTeammateSaveTool(sends, app.teammates),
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
