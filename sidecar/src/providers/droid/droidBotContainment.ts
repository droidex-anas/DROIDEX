import {
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Autonomy, BotToolSet, DroidProfile } from '@droidex/protocol';

import {
  BOT_AGENT_SERVERS,
  BOT_DROID_WEB_TOOLS,
  BOT_MCP_SERVER_NAME,
  botToolRole,
  isReadOnlyBot,
} from '../../bot/botMcpServer.js';
import { droidexUserDataDir } from '../../droidexPaths.js';
import { droidHome } from '../../droidProfiles.js';
import type { FactorySession } from '../../DroidRuntime.js';
import type { UpdateSessionSettingsParams } from '../../DroidRuntimeSession.js';

// How a Bot session runs on Droid (docs/internal/bot-architecture.md 4.3),
// each part checked against the real daemon:
// - Its daemon requires folder trust and trusts no folder, so Droid itself
//   skips the hooks, MCP servers, skills and AGENTS.md of the working folder
//   and every folder above it, before the session starts. DroidRuntime asks
//   that daemon about the folder it will really open, and needs a Droid this
//   was checked on.
// - Its user config is a Bot-only Factory home, reset on every open, so the
//   user's hooks, plugins and MCP servers never load. Transcripts stay in the
//   login's home, where DROIDEX history reads them.
// - The model is offered the droidex-bot server, the browser and computer use,
//   and its role's own tools: a writer those that build, the others only the
//   read and web tools. Droid's own "read" category also holds connector tools
//   that write, so the list is by name.
// - Droid itself runs at autonomy off, so every other step asks, and
//   SessionInteractions decides.

const READ_TOOL_IDS = [
  ...['Read', 'Grep', 'Glob', 'LS'],
  ...BOT_DROID_WEB_TOOLS,
  ...[BOT_MCP_SERVER_NAME, ...BOT_AGENT_SERVERS].map((name) => `mcp:${name}`),
];
const WRITE_TOOL_IDS = [
  ...READ_TOOL_IDS,
  'Create',
  'Edit',
  'ApplyPatch',
  'Execute',
  'TodoWrite',
  'AskUser',
];

const AUTH_FILES = ['auth.v2.file', 'auth.v2.key', 'auth.v2.loginkeychain'];
// No trusted folders, no hooks or plugins, and no syncing the account's own.
const BOT_SETTINGS = '{ "cloudConfigSync": false }\n';

export interface DroidBotEnvironment {
  readonly FACTORY_HOME_OVERRIDE: string;
  readonly FACTORY_SESSIONS_HOME: string;
  readonly FACTORY_REQUIRE_FOLDER_TRUST: '1';
}

/**
 * The environment a Bot session's Droid daemon runs with, or a refusal.
 * Undefined for a chat that is not a Bot session.
 */
export function droidBotEnvironment(
  botTools: BotToolSet | undefined,
  cwd: string | undefined,
  profile: DroidProfile | undefined,
): DroidBotEnvironment | undefined {
  if (!botTools) return undefined;
  const role = botToolRole(botTools);
  if (!role) throw new Error(`Unknown Bot tool set ${botTools}.`);
  if (!cwd) throw new Error('This Bot chat has no folder to check, so it was not opened on Droid.');
  const loginHome = droidHome(profile);
  return {
    FACTORY_HOME_OVERRIDE: prepareBotHome(loginHome, profile),
    FACTORY_SESSIONS_HOME: loginHome,
    FACTORY_REQUIRE_FOLDER_TRUST: '1',
  };
}

/** Home and a reader only read, so they run at off whatever they were asked to run at. */
export function droidBotAutonomy<Level extends Autonomy | undefined>(
  botTools: BotToolSet | undefined,
  autonomy: Level,
): Level | 'off' {
  return isReadOnlyBot(botTools) ? 'off' : autonomy;
}

/** Narrows an open Bot session to its tools. Run before its first turn, on create and on every load. */
export async function containDroidBotSession(
  session: Pick<FactorySession, 'updateSettings'>,
  botTools: BotToolSet | undefined,
): Promise<void> {
  // The daemon's update request takes `restrictToolIds`; the SDK's typed subset
  // does not list it yet.
  await session.updateSettings({
    restrictToolIds: botToolRole(botTools) === 'writer' ? WRITE_TOOL_IDS : READ_TOOL_IDS,
  } as UpdateSessionSettingsParams);
}

// One home per login profile. Its credentials are links to the selected
// login's, rebound on every open, so a profile moved to another login never
// runs on the old account.
function prepareBotHome(loginHome: string, profile: DroidProfile | undefined): string {
  const botHome = join(droidexUserDataDir(), 'bot', 'droid-home', profile ?? 'main');
  const factory = join(botHome, '.factory');
  mkdirSync(factory, { recursive: true });
  for (const name of AUTH_FILES) {
    const source = join(loginHome, '.factory', name);
    const link = join(factory, name);
    const current = lstatSync(link, { throwIfNoEntry: false });
    const bound = current?.isSymbolicLink() === true && readlinkSync(link) === source;
    if (current && !bound) unlinkSync(link);
    if (!bound && existsSync(source)) symlinkSync(source, link);
  }
  writeFileSync(join(factory, 'settings.json'), BOT_SETTINGS);
  for (const name of ['settings.local.json', 'mcp.json']) {
    const path = join(factory, name);
    if (existsSync(path))
      throw new Error(
        `${path} can run hooks or MCP servers in a Bot chat on Droid, so it was not opened.`,
      );
  }
  return botHome;
}
