import type { ProviderKind } from '@droidex/protocol';
import type { MARK_PATHS } from '../../components/ModelIcon';

export const PROVIDER_VISUALS: Record<
  ProviderKind,
  { mark: keyof typeof MARK_PATHS; artColor: string }
> = {
  droid: { mark: 'factory', artColor: '#ee6018' },
  claude: { mark: 'claude', artColor: '#d97757' },
  codex: { mark: 'openai', artColor: '#6e8bff' },
  devin: { mark: 'devin', artColor: '#d8d4cf' },
  opencode: { mark: 'opencode', artColor: '#cfcecd' },
  grok: { mark: 'xai', artColor: '#a78bfa' },
  copilot: { mark: 'copilot', artColor: '#8957e5' },
};
