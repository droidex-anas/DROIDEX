import { objectValue } from '../../values.js';
import { harnessMcpList } from '../acp/harnessMcpList.js';
import { configuredServer } from '../mcpConfig.js';
import { EVERY_TRANSPORT, type HarnessMcp, type ListedMcpServer } from '../mcpListing.js';

export const grokMcp: HarnessMcp = {
  list: async (cwd, signal) => {
    const found = await harnessMcpList('grok', cwd, signal);
    return found && grokServers(found.list, cwd);
  },
  sentAtStart: ({ definitions = '' }, about) => definitions + about,
  sharedTransports: EVERY_TRANSPORT,
  note: 'Grok Build lists its own servers without connecting to them.',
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
