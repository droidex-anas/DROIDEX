import type { Teammate } from '@droidex/protocol';
import type { ModelWish } from '../sidebar/modelOffers.js';

// Best value first, as docs/model-guide.md explains. Change both together.
const FOR_BUILDING: readonly ModelWish[] = [
  { model: 'Opus 5.6', effort: 'medium' },
  { model: 'Sonnet 5.6', effort: 'high' },
  { model: 'GPT-6.2 Sol', effort: 'xhigh' },
  { model: 'GPT-6.3 Astra', effort: 'medium' },
  { model: 'Gemini 4 Neon', effort: 'medium' },
];
const GOOD: Record<NonNullable<Teammate['preset']>, readonly ModelWish[]> = {
  qa: [
    { model: 'GPT-6.1 Terra', effort: 'medium' },
    { model: 'Gemini Helium', effort: 'xhigh' },
  ],
  reviewer: [
    { model: 'Sonnet 5.6', effort: 'high' },
    { model: 'Gemini 4 Neon', effort: 'high' },
    { model: 'GPT-6.2 Sol', effort: 'high' },
    { model: 'Kimi K3.1 Pro', effort: 'high' },
  ],
  triager: [
    { model: 'GPT-6.3 Astra', effort: 'high' },
    { model: 'GPT-6.2 Sol', effort: 'high' },
    { model: 'Opus 5.6', effort: 'high' },
  ],
  designer: [
    { model: 'Opus 5.6', effort: 'high' },
    { model: 'Gemini Helium', effort: 'xhigh' },
    { model: 'GPT-6.3 Astra', effort: 'high' },
  ],
  writer: [
    { model: 'Sonnet 5.6', effort: 'medium' },
    { model: 'Gemini 4 Carbon', effort: 'medium' },
  ],
  researcher: [
    { model: 'Gemini Helium', effort: 'xhigh' },
    { model: 'GPT-6.2 Sol', effort: 'high' },
    { model: 'Gemini 4 Neon', effort: 'high' },
  ],
};

/** What a teammate on Auto usually runs on. One the user made does general work. */
export function goodModels(preset: Teammate['preset']): readonly ModelWish[] {
  return preset ? [...GOOD[preset], ...FOR_BUILDING] : FOR_BUILDING;
}
