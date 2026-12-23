import type { AgentOption } from '../kit/contract';

/** The agents the preview's plans can choose from, until the bot reads your own. */
export const AGENT_OPTIONS: AgentOption[] = [
  {
    provider: 'claude',
    models: [
      { id: 'sonnet', name: 'Sonnet 5.6', efforts: ['low', 'medium', 'high'] },
      { id: 'opus', name: 'Opus 5.6', efforts: ['low', 'medium', 'high', 'max'] },
    ],
  },
  {
    provider: 'codex',
    models: [
      { id: 'sol', name: 'GPT-6.2 Sol', efforts: ['low', 'medium', 'high', 'xhigh'] },
      { id: 'astra', name: 'GPT-6 Astra', efforts: ['medium', 'high', 'xhigh'] },
    ],
  },
  { provider: 'droid', models: [{ id: 'core', name: 'Droid Core', efforts: ['low', 'high'] }] },
  { provider: 'grok', models: [{ id: 'grok', name: 'Grok 4.7', efforts: ['low', 'high'] }] },
  {
    provider: 'opencode',
    models: [{ id: 'kimi', name: 'Kimi K3', efforts: ['low', 'medium', 'high'] }],
  },
  { provider: 'devin', models: [{ id: 'swe', name: 'SWE-1.6', efforts: ['medium', 'high'] }] },
];

export function modelName(id: string): string {
  const models = AGENT_OPTIONS.flatMap((option) => option.models);
  return models.find((model) => model.id === id)?.name ?? id;
}
