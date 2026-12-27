import { objectValue } from '../../values.js';
import { harnessMcpList } from '../acp/harnessMcpList.js';
import { configuredServer } from '../mcpConfig.js';
import type { HarnessMcp, ListedMcpServer } from '../mcpListing.js';

export const grokMcp: HarnessMcp = {
  list: async (cwd, signal) => {
    const found = await harnessMcpList('grok', cwd, signal);
    return found && grokServers(found.list, cwd);
  },
  sentAtStart: ({ definitions = '' }, about) => definitions + about,
  // It would open a browser sign-in for each one that needs it, in every new chat.
  takesShared: false,
  note: "Grok Build lists its own servers without connecting to them. Droid's are left out, because it opens a browser sign-in for the ones that need one.",
};

export function grokServers(list: unknown, cwd: string | undefined): ListedMcpServer[] {
  return (Array.isArray(list) ? list : []).flatMap((entry: unknown) => {
    const { name, scope, ...config } = objectValue(entry) ?? {};
    if (typeof name !== 'string') return [];
    const project = scope === 'project' ? cwd : undefined;
    return {
      ...configuredServer(name, config, project ? 'This project' : 'Grok Build settings', project),
      fixed: 'Turn it off for every chat with `grok mcp disable`.',
    };
  });
}
