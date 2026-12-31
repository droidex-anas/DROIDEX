import { spawn, type ChildProcess } from 'node:child_process';
import {
  resolveSettings,
  type EffortLevel,
  type Options,
  type ResolvedSettings,
  type Settings,
} from '@anthropic-ai/claude-agent-sdk';

import {
  OUTSIDE_CHATS_SERVER,
  OUTSIDE_SECRETS_SERVER,
  type Autonomy,
  type ReasoningEffort,
} from '@droidex/protocol';
import type { ClaudeSessionInput } from './claudeSession.js';
import { mcpElicitation } from '../mcpElicitation.js';
import { childEnv } from '../../childEnv.js';
import { claudeContextEnv } from './claudeContextWindow.js';
import {
  CLAUDE_SESSIONS_TOOL_HOOKS,
  claudeAutoFixHook,
  type CommandFolders,
  claudeCanUseTool,
  claudePermissionMode,
} from './claudePermissions.js';
import { claudeCanvasHook } from './claudeCanvasHook.js';
import {
  applyBackgroundPriority,
  backgroundInvocation,
} from '../../processes/subprocessPriority.js';
import { claudeServers } from './claudeMcpServers.js';
import { mcpSwitches } from '../../mcpSwitches.js';
import { skillSwitches } from '../../skills/skillSwitches.js';
import { PROJECT_MCP_SERVER_NAME } from '../../projects/projectMcpPolicy.js';
import { sessionGuidance } from '../../sessionGuidance.js';
import {
  BOT_HOME_TOOLS,
  BOT_MCP_SERVER_NAME,
  BOT_READ_TOOLS,
  BOT_WRITE_TOOLS,
  botServers,
  botToolRole,
} from '../../bot/botMcpServer.js';

export function sessionOptions(
  input: ClaudeSessionInput,
  abortController: AbortController,
  isPlanning: () => boolean,
  onSpawn: (process: ChildProcess) => void,
  getAutonomy: () => Autonomy,
): Options {
  const effort = claudeEffort(input.reasoningEffort);
  const skillsOff = skillSwitches.offFor('claude', input.cwd);
  const folders: CommandFolders = new Map();
  const guidance = sessionGuidance(
    input.sessionPurpose,
    input.appDesignSystem,
    input.projectRole,
    input.systemPromptAppend,
  );
  return {
    abortController,
    cwd: input.cwd,
    pathToClaudeCodeExecutable: input.executable,
    ...(input.modelId ? { model: input.modelId } : {}),
    ...(effort ? { effort } : {}),
    // Both are always stated: the CLI would otherwise fall back to the user's
    // own saved preference, which this chat never asked for.
    settings: {
      ultracode: input.ultracode ?? false,
      fastMode: input.fastMode ?? false,
      deniedMcpServers: deniedServers(input.mcpServers, input.cwd),
      ...(skillsOff.length
        ? { skillOverrides: Object.fromEntries(skillsOff.map((name) => [name, 'off' as const])) }
        : {}),
      // What Bot commits and opens names no agent, and it loads no settings file that could say so.
      ...(botToolRole(input.botTools) && { attribution: { commit: '', pr: '' } }),
    },
    ...(input.resumeId && !input.resumeUnsaved
      ? { resume: input.resumeId }
      : { sessionId: input.resumeId ?? input.appSessionId }),
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      ...(guidance ? { append: guidance } : {}),
      // Claude Code otherwise resumes with the text the conversation began with.
      ...(input.editableGuidance ? { snapshot: false } : {}),
    },
    ...roleScope(input),
    includePartialMessages: true,
    forwardSubagentText: true,
    // The Spec toggle owns plan mode, so the model may not enter it on its own:
    // at high autonomy bypassPermissions skips canUseTool altogether and a
    // refusal there would never run. ExitPlanMode stays available because it is
    // how the model hands its plan over, and plan mode always asks the callback.
    // A chat has its own secret and chat tools. The servers the user added for
    // Claude Code in the terminal sit in the same user config, and through them
    // a chat could pass as that terminal agent.
    disallowedTools: [
      'EnterPlanMode',
      `mcp__${OUTSIDE_SECRETS_SERVER}`,
      `mcp__${OUTSIDE_CHATS_SERVER}`,
    ],
    permissionMode:
      input.interactionMode === 'spec'
        ? 'plan'
        : claudePermissionMode(input.autonomy === 'medium' ? 'off' : input.autonomy),
    // Consent to the bypass mode, not the mode itself: the CLI reads this flag
    // only as "this host may use bypassPermissions" and takes the mode from
    // permissionMode. Raising autonomy to high mid-session switches the mode
    // with setPermissionMode, which the CLI refuses without this.
    allowDangerouslySkipPermissions: true,
    canUseTool: claudeCanUseTool(
      input.appSessionId,
      input.interactions,
      isPlanning,
      getAutonomy,
      folders,
    ),
    onElicitation: (request, options) =>
      mcpElicitation(
        { ...request, mode: request.mode ?? 'form' },
        input.interactions,
        options.signal,
      ),
    hooks: {
      PreToolUse: [
        claudeAutoFixHook(input.interactions, folders),
        ...(CLAUDE_SESSIONS_TOOL_HOOKS?.PreToolUse ?? []),
        ...(input.canvasActiveScope ? [claudeCanvasHook(input.canvasActiveScope)] : []),
      ],
    },
    // The SDK would otherwise own the subprocess privately; spawning it here is
    // what gives the session a pid for the agent-process monitor to track and
    // kill, the way it tracks Droid's.
    // This replaces the subprocess environment rather than adding to it, which
    // is why childEnv copies process.env: the CLI needs the user's PATH, HOME
    // and login, and only the app's own variables are left behind.
    // The CLI offers its todo tools to current models only when asked, and the
    // incremental Task* tools then unless tasks are off. TodoWrite sends the
    // whole plan on every update, which is what the plan card shows.
    env: {
      ...childEnv(),
      CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
      CLAUDE_CODE_ENABLE_TASKS: '0',
      ...input.extraEnv,
    },
    // `env` below is the one set above; a 200k chat adds its own disable flag.
    spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
      const childEnvWithContext = claudeContextEnv(env, input.contextWindowTokens);
      const launch = backgroundInvocation(command, args, { cwd, env: childEnvWithContext });
      const child = spawn(launch.command, launch.args, {
        ...(cwd !== undefined ? { cwd } : {}),
        env: childEnvWithContext,
        signal,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      applyBackgroundPriority(child);
      // Nothing else reads stderr on this path, and a full pipe would stall the
      // CLI mid-turn.
      child.stderr.resume();
      onSpawn(child);
      return child;
    },
    // HOME is never overridden: on macOS it also relocates the login keychain,
    // and the CLI then reports the user as signed out.
  };
}

/**
 * The servers of the user's own Claude Code settings this chat goes without: the
 * ones an agent outside DROIDEX reaches it through, and the ones switched off.
 * A server this chat was given replaces the user's own one of the same name. Only
 * the name is denied, because separate servers and accounts can share an address.
 */
function deniedServers(
  given: ClaudeSessionInput['mcpServers'],
  cwd: string,
): NonNullable<Settings['deniedMcpServers']> {
  return [
    { serverName: OUTSIDE_SECRETS_SERVER },
    { serverName: OUTSIDE_CHATS_SERVER },
    ...mcpSwitches
      .offFor('claude', () => claudeServers(cwd))
      .filter(({ name }) => !Object.hasOwn(given, name))
      .map(({ name }) => ({ serverName: name })),
  ];
}

const BOT_BUILT_IN_TOOLS = {
  home: BOT_HOME_TOOLS,
  reader: BOT_READ_TOOLS,
  writer: BOT_WRITE_TOOLS,
};

/** The built-in tools, MCP servers and settings files a session's role allows. */
function roleScope(
  input: ClaudeSessionInput,
): Pick<Options, 'tools' | 'mcpServers' | 'strictMcpConfig' | 'settingSources'> {
  // A Project session has no job without its Project tools, and a lead has no
  // tool search to find them with, so they are always in view.
  const project = input.mcpServers[PROJECT_MCP_SERVER_NAME];
  const mcpServers = input.projectRole
    ? { ...input.mcpServers, [PROJECT_MCP_SERVER_NAME]: { ...project, alwaysLoad: true } }
    : input.mcpServers;
  const botRole = botToolRole(input.botTools);
  // A Bot session loads no settings file: their hooks, plugins, helpers and
  // permission rules act outside its tool scope, and a child can start from
  // anyone's pull request. strictMcpConfig drops only their MCP servers, so it
  // has its role's Bot tools and the servers beside them. The Bot tools are
  // always in view; the others wait for a tool search. Its guide has it read
  // CLAUDE.md.
  if (botRole) {
    if (!Object.hasOwn(mcpServers, BOT_MCP_SERVER_NAME))
      throw new Error(`This Bot ${botRole} chat was opened without its Bot tools.`);
    return {
      tools: BOT_BUILT_IN_TOOLS[botRole],
      mcpServers: {
        [BOT_MCP_SERVER_NAME]: { ...mcpServers[BOT_MCP_SERVER_NAME], alwaysLoad: true },
        ...Object.fromEntries(
          Object.entries(mcpServers).filter(([name]) => botServers(botRole).includes(name)),
        ),
      },
      strictMcpConfig: true,
      settingSources: [],
    };
  }
  const settingSources: Options['settingSources'] = ['user', 'project', 'local'];
  // A Project lead works only through its Project tools: no built-in tools, and
  // none of the MCP servers the user's own Claude Code config would add.
  if (input.projectRole === 'lead')
    return { tools: [], mcpServers, strictMcpConfig: true, settingSources };
  // A rescue agent reads the worktree and writes only through its report.
  if (input.projectRole === 'rescue')
    return { tools: ['Read', 'Glob', 'Grep'], mcpServers, strictMcpConfig: true, settingSources };
  return { mcpServers, settingSources };
}

// Settings that make Claude Code run a program in a headless session.
const EXECUTABLE_SETTINGS = [
  'hooks',
  'apiKeyHelper',
  'proxyAuthHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'gcpAuthRefresh',
  'otelHeadersHelper',
  'policyHelper',
  'enabledPlugins',
] as const satisfies readonly (keyof Settings)[];

/** The executable settings the managed policy tier sets, which no session can turn off. */
export function managedExecutableSettings(resolved: ResolvedSettings): string[] {
  const keys = resolved.sources
    .filter(({ source }) => source === 'managed')
    .flatMap(({ settings }) =>
      EXECUTABLE_SETTINGS.filter((key) => {
        const value: unknown = settings[key];
        return typeof value === 'object' && value !== null
          ? Object.keys(value).length > 0
          : value !== undefined;
      }),
    );
  return [...new Set(keys)];
}

/**
 * A Bot reader runs nothing, but Claude Code still loads its managed policy
 * tier, and managed hooks and helpers run whatever the session turns off. It
 * opens only where that tier runs nothing. Home and a writer run programs
 * anyway, and that tier belongs to whoever manages the computer.
 */
export async function requireNoManagedExecutables(cwd: string): Promise<void> {
  const managed = managedExecutableSettings(await resolveSettings({ cwd, settingSources: [] }));
  if (managed.length)
    throw new Error(
      `This Bot chat was not opened: Claude Code's managed settings run programs it cannot turn off (${managed.join(', ')}).`,
    );
}

// DROIDEX's effort vocabulary is the union of every harness's; Claude Code
// takes the five levels it publishes and nothing else, so a level from another
// harness leaves the session on its own default rather than being coerced.
const CLAUDE_EFFORTS: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export function claudeEffort(effort: ReasoningEffort | undefined): EffortLevel | undefined {
  return CLAUDE_EFFORTS.find((candidate) => candidate === effort);
}
