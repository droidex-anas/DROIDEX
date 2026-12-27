import type { ProviderKind } from '@droidex/protocol';

import type { HarnessSkills } from './skillListing.js';

/**
 * How each harness loads skills. A new harness, over ACP or not, adds its line
 * here. It is loaded with the page that asks, so none of it costs anything at startup.
 */
export async function skillHarnesses(): Promise<Record<ProviderKind, HarnessSkills>> {
  const [droid, claude, codex, devin, opencode, copilot, grok, antigravity] = await Promise.all([
    import('./droid/droidSkills.js').then(({ droidSkills }) => droidSkills),
    import('./claude/claudeSkills.js').then(({ claudeSkills }) => claudeSkills),
    import('./codex/codexSkills.js').then(({ codexSkills }) => codexSkills),
    import('./devin/devinSkills.js').then(({ devinSkills }) => devinSkills),
    import('./opencode/opencodeSkills.js').then(({ openCodeSkills }) => openCodeSkills),
    import('./copilot/copilotSkills.js').then(({ copilotSkills }) => copilotSkills),
    import('./grok/grokSkills.js').then(({ grokSkills }) => grokSkills),
    import('./antigravity/antigravitySkills.js').then(({ antigravitySkills }) => antigravitySkills),
  ]);
  return { droid, claude, codex, devin, opencode, copilot, grok, antigravity };
}
