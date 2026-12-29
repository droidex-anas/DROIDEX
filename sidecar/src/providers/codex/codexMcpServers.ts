import { join } from 'node:path';
import { parse } from 'smol-toml';
import { objectValue } from '../../values.js';
import { configuredServer, projectFolders, readConfig } from '../mcpConfig.js';
import { homeRelative, sentAsLine, type HarnessMcp, type ListedMcpServer } from '../mcpListing.js';
import { resolveCodexPath } from './codexExecutable.js';
import { codexHome } from './codexHarnessProcesses.js';

export const CODEX_APPS_SERVER = 'codex_apps';

export const codexMcp: HarnessMcp = {
  list: (cwd) => (resolveCodexPath() ? codexServers(cwd) : undefined),
  sentAtStart: sentAsLine,
  sharedTransports: ['stdio', 'http'],
  note: 'From local settings. Tools supplied at runtime may be missing.',
  ownNewChatsOnly: true,
};

export function codexServers(cwd: string | undefined): ListedMcpServer[] {
  const servers = new Map<string, ListedMcpServer>();
  const userFile = join(codexHome(), 'config.toml');
  function add(file: string, project?: string) {
    const config = readConfig(file, parse);
    for (const [name, entry] of Object.entries(objectValue(config.mcp_servers) ?? {}))
      servers.set(name, configuredServer(name, entry, homeRelative(file), project));
    for (const [plugin, settings] of Object.entries(objectValue(config.plugins) ?? {})) {
      const options = objectValue(settings);
      if (options?.enabled === false) continue;
      for (const [name, entry] of Object.entries(objectValue(options?.mcp_servers) ?? {})) {
        const disabled = objectValue(entry)?.enabled === false;
        servers.set(JSON.stringify([plugin, name]), {
          name,
          plugin,
          project,
          origin: `${plugin} plugin`,
          status: disabled ? 'disabled' : 'unchecked',
        });
      }
    }
    const apps = objectValue(config.features)?.apps;
    if (typeof apps === 'boolean')
      servers.set(CODEX_APPS_SERVER, {
        name: CODEX_APPS_SERVER,
        label: 'ChatGPT apps',
        project,
        origin: 'ChatGPT account',
        status: apps ? 'unchecked' : 'disabled',
      });
  }
  add(userFile);
  for (const dir of cwd ? projectFolders(cwd) : []) {
    const file = join(dir, '.codex', 'config.toml');
    if (file !== userFile) add(file, dir);
  }
  return [...servers.values()];
}
