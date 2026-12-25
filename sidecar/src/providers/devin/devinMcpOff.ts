import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { droidexUserDataDir } from '../../droidexPaths.js';
import { mcpSwitches } from '../../mcpSwitches.js';
import { objectValue } from '../../values.js';

const SERVERS_FILE = 'mcp_config.json';

/** Whether a Devin this sidecar started may still read the overlay. */
let isOverlayUsed = false;

/** How `devin acp` starts without the servers switched off for Devin. */
export interface DevinMcpOff {
  args: string[];
  env: Record<string, string>;
}

/**
 * Devin has no per-chat switch for a server, only the servers file in its config
 * folder. So the chat gets a config folder of DROIDEX's own: links to everything
 * in the user's, and a servers file that also turns these off. `--config` keeps
 * Devin writing its preferences to the user's real file.
 */
export function devinMcpOff(base: Readonly<Record<string, string>>): DevinMcpOff {
  const overlay = join(droidexUserDataDir(), 'devin-config');
  const names = mcpSwitches.offFor('devin').map(({ name }) => name);
  if (names.length === 0) {
    // It holds a copy of the user's servers file, so it goes once no chat can be reading it.
    if (!isOverlayUsed) rmSync(overlay, { recursive: true, force: true });
    return { args: [], env: {} };
  }
  isOverlayUsed = true;
  const configHome = base.XDG_CONFIG_HOME || join(homedir(), '.config');
  const userDevin = join(configHome, 'devin');
  const overlayDevin = join(overlay, 'devin');
  mkdirSync(overlayDevin, { recursive: true, mode: 0o700 });
  linkEntries(configHome, overlay, ['devin']);
  linkEntries(userDevin, overlayDevin, [SERVERS_FILE]);

  const settings = readServersFile(join(userDevin, SERVERS_FILE));
  const servers = { ...objectValue(settings.mcpServers) };
  for (const name of names) servers[name] = { ...objectValue(servers[name]), disabled: true };
  const file = join(overlayDevin, SERVERS_FILE);
  const temporary = `${file}.${String(process.pid)}.tmp`;
  writeFileSync(temporary, JSON.stringify({ ...settings, mcpServers: servers }), { mode: 0o600 });
  renameSync(temporary, file);

  const userConfig = join(userDevin, 'config.json');
  return {
    args: existsSync(userConfig) ? ['--config', userConfig] : [],
    env: { XDG_CONFIG_HOME: overlay },
  };
}

function linkEntries(from: string, to: string, except: readonly string[]): void {
  if (!existsSync(from)) return;
  const linked = new Set(readdirSync(to));
  for (const entry of readdirSync(from))
    if (!linked.has(entry) && !except.includes(entry))
      symlinkSync(join(from, entry), join(to, entry));
}

function readServersFile(file: string): Record<string, unknown> {
  try {
    return objectValue(JSON.parse(readFileSync(file, 'utf8'))) ?? {};
  } catch (error) {
    if (existsSync(file)) console.warn('Could not read the Devin MCP servers file:', error);
    return {};
  }
}
