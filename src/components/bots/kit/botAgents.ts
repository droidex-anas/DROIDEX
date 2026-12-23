import type { ProviderKind } from '@droidex/protocol';

/** The agents a bot hands work to, in the order they line up. */
export const BOT_AGENTS: readonly ProviderKind[] = [
  'claude',
  'codex',
  'droid',
  'opencode',
  'devin',
];

/** The ones the bot itself can run on. */
export const HOME_AGENTS = ['codex', 'claude', 'droid'] as const satisfies ProviderKind[];
export type HomeAgent = (typeof HOME_AGENTS)[number];
