import type { ProviderKind } from '@droidex/protocol';

import type { OpenDroid } from './droid/droidMcpServers.js';
import type { HarnessMcp } from './mcpListing.js';

export type Harnesses = Record<ProviderKind, HarnessMcp>;

/**
 * How each harness loads MCP servers. A new harness adds its line here. It is
 * loaded with the page that asks, so none of it costs anything at startup.
 */
export async function mcpHarnesses(openDroid: OpenDroid): Promise<Harnesses> {
  const [droid, claude, codex, devin, opencode] = await Promise.all([
    import('./droid/droidMcpServers.js').then(({ droidMcp }) => droidMcp(openDroid)),
    import('./claude/claudeMcpServers.js').then(({ claudeMcp }) => claudeMcp),
    import('./codex/codexMcpServers.js').then(({ codexMcp }) => codexMcp),
    import('./devin/devinMcpServers.js').then(({ devinMcp }) => devinMcp),
    import('./opencode/opencodeMcpServers.js').then(({ openCodeMcp }) => openCodeMcp),
  ]);
  return { droid, claude, codex, devin, opencode };
}
