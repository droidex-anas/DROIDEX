import { homedir } from 'node:os';
import { join } from 'node:path';
import { objectValue } from '../../values.js';
import { configuredServer, projectFolders, readConfig } from '../mcpConfig.js';
import {
  EVERY_TRANSPORT,
  homeRelative,
  type HarnessMcp,
  type ListedMcpServer,
} from '../mcpListing.js';
import { resolveClaudePath } from './claudeExecutable.js';

export const claudeMcp: HarnessMcp = {
  list: (cwd) => (resolveClaudePath() ? claudeServers(cwd) : undefined),
  sentAtStart: ({ name, tools = [] }, about) =>
    tools.map((tool) => `mcp__${name}__${tool.name}\n`).join('') + about,
  sharedTransports: EVERY_TRANSPORT,
  note: 'From local settings. Account and plugin servers may only appear in a running chat.',
};

export function claudeServers(cwd: string | undefined): ListedMcpServer[] {
  const file = join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), '.claude.json');
  const config = readConfig(file);
  const servers = new Map<string, ListedMcpServer>();
  function add(entries: unknown, origin: string, project?: string) {
    for (const [name, entry] of Object.entries(objectValue(entries) ?? {}))
      servers.set(name, configuredServer(name, entry, origin, project));
  }
  add(config.mcpServers, homeRelative(file));
  const folders = cwd ? projectFolders(cwd) : [];
  for (const dir of folders) {
    const path = join(dir, '.mcp.json');
    add(readConfig(path).mcpServers, homeRelative(path), dir);
  }
  const projects = objectValue(config.projects);
  const root = folders.reverse().find((dir) => projects && Object.hasOwn(projects, dir));
  const local = root ? objectValue(projects?.[root]) : undefined;
  add(local?.mcpServers, `${homeRelative(file)}, this project`, root);
  for (const disabled of [config.disabledMcpServers, local?.disabledMcpServers]) {
    if (!Array.isArray(disabled)) continue;
    for (const server of servers.values())
      if (disabled.includes(server.name)) server.status = 'disabled';
  }
  return [...servers.values()];
}
