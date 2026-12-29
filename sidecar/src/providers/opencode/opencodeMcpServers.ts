import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';
import { objectValue } from '../../values.js';
import { configuredServer, projectFolders, readConfig } from '../mcpConfig.js';
import {
  EVERY_TRANSPORT,
  homeRelative,
  type HarnessMcp,
  type ListedMcpServer,
} from '../mcpListing.js';
import { resolveOpenCodePath } from './opencodeExecutable.js';

export const openCodeMcp: HarnessMcp = {
  list: (cwd) => (resolveOpenCodePath() ? openCodeServers(cwd) : undefined),
  sentAtStart: ({ definitions = '' }, about) => definitions + about,
  sharedTransports: EVERY_TRANSPORT,
  note: 'OpenCode sends tools in full. Their sizes are unknown until they connect.',
};

function jsonc(text: string): unknown {
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, { allowTrailingComma: true });
  if (errors.length) throw new Error('Invalid OpenCode configuration.');
  return value;
}

export function openCodeServers(cwd: string | undefined, env = process.env): ListedMcpServer[] {
  const servers = new Map<string, ListedMcpServer>();
  function add(config: unknown, origin: string, project?: string) {
    const mcp = objectValue(objectValue(config)?.mcp);
    for (const [name, entry] of Object.entries(objectValue(mcp?.servers) ?? mcp ?? {}))
      servers.set(name, configuredServer(name, entry, origin, project));
  }
  function file(path: string, project?: string) {
    add(readConfig(path, jsonc), homeRelative(path), project);
  }
  function folder(dir: string, project?: string) {
    for (const name of ['opencode.json', 'opencode.jsonc']) file(join(dir, name), project);
  }
  const user = join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'opencode');
  file(join(user, 'config.json'));
  folder(user);
  if (env.OPENCODE_CONFIG) file(env.OPENCODE_CONFIG);
  if (!env.OPENCODE_DISABLE_PROJECT_CONFIG)
    for (const dir of cwd ? projectFolders(cwd) : []) {
      folder(dir, dir);
      folder(join(dir, '.opencode'), dir);
    }
  if (env.OPENCODE_CONFIG_DIR) folder(env.OPENCODE_CONFIG_DIR);
  if (env.OPENCODE_CONFIG_CONTENT) add(jsonc(env.OPENCODE_CONFIG_CONTENT), 'OpenCode environment');
  return [...servers.values()];
}
