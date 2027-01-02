import type { Teammate } from '@droidex/protocol';

// Best value at medium first, as docs/model-guide.md explains. Change both together.
const FOR_BUILDING = ['Sonnet 5.6', 'GPT-6.2 Sol', 'Gemini 4 Neon', 'GPT-6.1 Terra'];
const GOOD: Record<NonNullable<Teammate['preset']>, readonly string[]> = {
  reviewer: ['Sonnet 5.6', 'Gemini 4 Neon', 'GPT-6.2 Sol', 'Kimi K3.1 Pro'],
  triager: ['GPT-6.1 Terra', 'Sonnet 5.6', 'GPT-6.2 Sol'],
  qa: ['GPT-6.1 Terra', 'Gemini Helium'],
  designer: ['Opus 5.6', 'Gemini Helium', 'GPT-6.3 Astra'],
  writer: ['Sonnet 5.6', 'Gemini Helium'],
  researcher: ['Gemini Helium', 'GPT-6.2 Sol', 'Gemini 4 Neon'],
};

/** What a teammate on Auto usually runs on. One the user made does general work. */
export function goodModels(preset: Teammate['preset']): readonly string[] {
  return preset ? [...GOOD[preset], ...FOR_BUILDING] : FOR_BUILDING;
}
