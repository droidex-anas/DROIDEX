import type { ProviderKind } from '@droidex/protocol';

import type { HarnessMcp } from './mcpListing.js';

export type Harnesses = Record<ProviderKind, HarnessMcp>;

/**
 * How each harness loads MCP servers. A new harness adds its line here. It is
 * loaded with the page that asks, so none of it costs anything at startup.
 */
export async function mcpHarnesses(): Promise<Harnesses> {
  const [droid, claude, codex, devin, opencode, copilot, grok, antigravity] = await Promise.all([
    import('./droid/droidMcpServers.js').then(({ droidMcp }) => droidMcp),
    import('./claude/claudeMcpServers.js').then(({ claudeMcp }) => claudeMcp),
    import('./codex/codexMcpServers.js').then(({ codexMcp }) => codexMcp),
    import('./devin/devinMcpServers.js').then(({ devinMcp }) => devinMcp),
    import('./opencode/opencodeMcpServers.js').then(({ openCodeMcp }) => openCodeMcp),
    import('./copilot/copilotMcpServers.js').then(({ copilotMcp }) => copilotMcp),
    import('./grok/grokMcpServers.js').then(({ grokMcp }) => grokMcp),
    import('./antigravity/antigravityMcpServers.js').then(({ antigravityMcp }) => antigravityMcp),
  ]);
  return { droid, claude, codex, devin, opencode, copilot, grok, antigravity };
}
