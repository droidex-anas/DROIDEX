import { homedir } from 'node:os';
import { join } from 'node:path';
import { HARNESSES } from '@droidex/protocol';
import { resolveHarnessCli } from '../../Environment.js';
import { objectValue } from '../../values.js';
import { configuredServer, readConfig } from '../mcpConfig.js';
import {
  EVERY_TRANSPORT,
  homeRelative,
  sentAsLine,
  type HarnessMcp,
  type ListedMcpServer,
} from '../mcpListing.js';
import { skillProjects } from '../skillListing.js';

export const antigravityMcp: HarnessMcp = {
  list: (cwd) =>
    resolveHarnessCli(HARNESSES.antigravity.cli) ? antigravityServers(cwd) : undefined,
  sentAtStart: sentAsLine,
  sharedTransports: EVERY_TRANSPORT,
  note: 'From local settings. Servers that Antigravity plugins add are not listed.',
};

export function antigravityServers(cwd: string | undefined): ListedMcpServer[] {
  const servers = new Map<string, ListedMcpServer>();
  function add(file: string, project?: string) {
    for (const [name, entry] of Object.entries(objectValue(readConfig(file).mcpServers) ?? {})) {
      const config = objectValue(entry);
      const url = config?.serverUrl ?? config?.url;
      servers.set(name, {
        ...configuredServer(name, url ? { ...config, url } : entry, homeRelative(file), project),
        fixed: 'Antigravity has no setting to leave one server out of a chat.',
      });
    }
  }
  add(join(homedir(), '.gemini', 'config', 'mcp_config.json'));
  for (const dir of cwd ? skillProjects(cwd).reverse() : [])
    add(join(dir, '.agents', 'mcp_config.json'), dir);
  return [...servers.values()];
}
