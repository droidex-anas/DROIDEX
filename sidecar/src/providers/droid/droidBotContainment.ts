import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { BotToolSet, DroidProfile } from '@droidex/protocol';

import { BOT_MCP_SERVER_NAME, botToolRole } from '../../bot/botMcpServer.js';
import { droidexUserDataDir } from '../../droidexPaths.js';
import { droidHome } from '../../droidProfiles.js';
import type { FactorySession } from '../../DroidRuntime.js';
import type { UpdateSessionSettingsParams } from '../../DroidRuntimeSession.js';
import { objectValue } from '../../values.js';

// How a Bot session runs on Droid (docs/internal/bot-architecture.md 4.3),
// each part checked against the real daemon:
// - Its daemon reads config from a Bot-only Factory home, so the user's hooks,
//   plugins and MCP servers never load. Transcripts stay in the login's home,
//   where DROIDEX history reads them.
// - Droid runs a repository's .factory hooks and MCP servers from the working
//   folder and every folder above it, and no setting turns that off
//   (`hooksDisabled` does not), so such a folder is refused.
// - The model is offered only the read tools and the droidex-bot server.
//   Droid's own "read" category also holds connector tools that write, so the
//   list is by name.
// - Autonomy is off, so every other step asks, and SessionInteractions decides.
// A writer is refused: Droid has no sandbox that keeps one inside its worktree.

export const DROID_BOT_TOOL_IDS = ['Read', 'Grep', 'Glob', 'LS', `mcp:${BOT_MCP_SERVER_NAME}`];

const AUTH_FILES = ['auth.v2.file', 'auth.v2.key', 'auth.v2.loginkeychain'];
const CONFIG_FILES = ['settings.json', 'settings.local.json', 'mcp.json'];

export interface DroidBotEnvironment {
  readonly FACTORY_HOME_OVERRIDE: string;
  readonly FACTORY_SESSIONS_HOME: string;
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
  if (role === 'writer')
    throw new Error('A Bot writer cannot run on Droid: Droid cannot keep it inside its worktree.');
  const loginHome = droidHome(profile);
  const botHome = prepareBotHome(loginHome, profile);
  requireNoDroidConfig([botHome, ...foldersFrom(cwd)]);
  return { FACTORY_HOME_OVERRIDE: botHome, FACTORY_SESSIONS_HOME: loginHome };
}

/**
 * Narrows an open Bot session to its tools. Run before its first turn, on
 * create and on every load. Checks the Bot home again, because Droid writes
 * synced settings into it while the session opens.
 */
export async function containDroidBotSession(
  session: Pick<FactorySession, 'updateSettings'>,
  env: DroidBotEnvironment,
): Promise<void> {
  // The daemon's update request takes `restrictToolIds`; the SDK's typed subset
  // does not list it yet.
  await session.updateSettings({
    restrictToolIds: DROID_BOT_TOOL_IDS,
  } as UpdateSessionSettingsParams);
  requireNoDroidConfig([env.FACTORY_HOME_OVERRIDE]);
}

// One home per login, holding only links to the login's credentials and a
// setting that stops Droid syncing the account's settings into it.
function prepareBotHome(loginHome: string, profile: DroidProfile | undefined): string {
  const botHome = join(droidexUserDataDir(), 'bot', 'droid-home', profile ?? 'main');
  const factory = join(botHome, '.factory');
  mkdirSync(factory, { recursive: true });
  for (const name of AUTH_FILES) {
    const source = join(loginHome, '.factory', name);
    const link = join(factory, name);
    if (existsSync(source) && !lstatSync(link, { throwIfNoEntry: false }))
      symlinkSync(source, link);
  }
  const settings = join(factory, 'settings.json');
  if (!existsSync(settings)) writeFileSync(settings, '{ "cloudConfigSync": false }\n');
  return botHome;
}

// Each folder Droid reads project config from, the working folder up to the
// root. The user's home is skipped: Droid reads its .factory as user config,
// which the Bot home replaces.
function foldersFrom(cwd: string): string[] {
  const folders: string[] = [];
  for (let folder = cwd; ; folder = dirname(folder)) {
    if (folder !== homedir()) folders.push(folder);
    if (dirname(folder) === folder) return folders;
  }
}

function requireNoDroidConfig(folders: readonly string[]): void {
  for (const folder of folders) {
    for (const name of CONFIG_FILES) {
      const path = join(folder, '.factory', name);
      if (existsSync(path) && runsSomething(path, name))
        throw new Error(
          `${path} can run hooks, plugins or MCP servers that a Bot chat on Droid cannot contain, so it was not opened.`,
        );
    }
  }
}

// Any MCP file can start a server. A settings file is allowed only when it
// parses and names no hooks and no plugins.
function runsSomething(path: string, name: string): boolean {
  if (name === 'mcp.json') return true;
  let settings: Record<string, unknown> | undefined;
  try {
    settings = objectValue(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return true;
  }
  return !settings || hasEntries(settings.hooks) || hasEntries(settings.enabledPlugins);
}

function hasEntries(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  const record = objectValue(value);
  return record ? Object.keys(record).length > 0 : value !== undefined && value !== null;
}
