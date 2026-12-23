// The agents a bot hands work to: the app's own, plus Grok Build, which the
// app itself does not run yet.

import type { ProviderKind } from '@droidex/protocol';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../../../features/providers/providerIdentity';
import type { Provider } from '../../ModelIcon';

export type BotAgent = ProviderKind | 'grok';

/** In the order they line up. */
export const BOT_AGENTS: readonly BotAgent[] = [
  'claude',
  'codex',
  'droid',
  'grok',
  'opencode',
  'devin',
];

export type HomeAgent = Extract<BotAgent, 'codex' | 'claude' | 'droid'>;

/** The agents the bot itself can run on; it starts on the first of these you have. */
export const HOME_AGENTS: readonly HomeAgent[] = ['codex', 'claude', 'droid'];

export const AGENT_LABELS: Record<BotAgent, string> = { ...PROVIDER_LABELS, grok: 'Grok Build' };

export const AGENT_MARKS: Record<BotAgent, Provider> = { ...PROVIDER_MARKS, grok: 'xai' };
