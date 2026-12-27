import {
  HARNESSES,
  LISTED_HARNESSES,
  mapHarnesses,
  type HarnessDefinition,
} from '@droidex/protocol';

export const harnessNames = mapHarnesses<string>((provider) => HARNESSES[provider].name);

const NAMES = new Intl.ListFormat('en', { type: 'conjunction' });

/** The harnesses with a model setting, by name. */
export function harnessesWithModels(setting: keyof HarnessDefinition['models']): string {
  return NAMES.format(
    LISTED_HARNESSES.filter((provider) => HARNESSES[provider].models[setting]).map(
      (provider) => harnessNames[provider],
    ),
  );
}

export const ULTRACODE_UNSUPPORTED = `Ultracode is only supported for ${harnessesWithModels('ultracode')} chats.`;
export const CONTEXT_WINDOW_UNSUPPORTED = `Context window selection is only supported for ${harnessesWithModels('contextWindow')} chats.`;
