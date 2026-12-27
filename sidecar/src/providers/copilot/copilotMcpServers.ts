import { objectValue } from '../../values.js';
import { harnessMcpList } from '../acp/harnessMcpList.js';
import { configuredServer } from '../mcpConfig.js';
import type { HarnessMcp, ListedMcpServer } from '../mcpListing.js';

export const copilotMcp: HarnessMcp = {
  list: async (cwd, signal) => {
    const found = await harnessMcpList('copilot', cwd, signal);
    return found && copilotServers(found.list, cwd);
  },
  sentAtStart: ({ definitions = '' }, about) => definitions + about,
  takesShared: true,
  note: 'Copilot CLI lists its servers without connecting to them.',
};

const ORIGINS: Record<string, string> = {
  builtin: 'Built into Copilot CLI',
  user: 'Copilot CLI settings',
  workspace: 'This project',
};

export function copilotServers(list: unknown, cwd: string | undefined): ListedMcpServer[] {
  return Object.entries(objectValue(objectValue(list)?.mcpServers) ?? {}).map(([name, entry]) => {
    const { source, sourcePlugin } = objectValue(entry) ?? {};
    const origin = typeof source === 'string' ? (ORIGINS[source] ?? source) : 'Copilot CLI';
    return {
      ...configuredServer(name, entry, origin, source === 'workspace' ? cwd : undefined),
      ...(typeof sourcePlugin === 'string' ? { plugin: sourcePlugin } : {}),
      fixed: 'Turn it off for every chat with `copilot mcp disable`.',
    };
  });
}
