import { harnessDefinition, type Autonomy, type ProviderKind } from '@droidex/protocol';
import { getLocalStorage } from './localStorage';

// The five autonomy levels are the app's permission modes, in one
// vocabulary every harness speaks. The persisted app default lives in
// localStorage, initializes on first run, and is edited only from Settings;
// per-draft and per-session values never rewrite it.

export const AUTONOMY_LEVELS: readonly Autonomy[] = ['off', 'low', 'medium', 'high', 'bypass'];

const FIRST_RUN_DEFAULT_AUTONOMY: Autonomy = 'medium';

export const AUTONOMY_LABELS: Record<Autonomy, string> = {
  off: 'Supervised',
  low: 'Auto-accept edits',
  medium: 'Auto',
  high: 'Full access',
  bypass: 'Bypass permissions',
};

export const AUTONOMY_DESCRIPTIONS: Record<Autonomy, string> = {
  off: 'Ask before commands and file changes.',
  low: 'Auto-approve edits, ask before other actions.',
  medium: 'Supported providers approve routine actions; others still ask.',
  high: 'Allow commands and edits without prompts.',
  bypass: 'Skip what the harness allows; some actions still ask.',
};

// What the chosen mode means on the chat's own harness, where the harness
// makes it mean something in particular. Absent when it means nothing extra,
// so the menu never invents a consequence to fill the line.
export function autonomyConsequence(
  provider: ProviderKind | undefined,
  level: Autonomy,
): string | undefined {
  return provider && harnessDefinition(provider).autonomy.notes[level];
}

const DEFAULT_AUTONOMY_STORAGE_KEY = 'droid-default-autonomy';

export function normalizeAutonomy(value: unknown): Autonomy | undefined {
  if (
    value === 'off' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'bypass'
  )
    return value;
  return undefined;
}

export function loadDefaultAutonomy(): Autonomy {
  try {
    return (
      normalizeAutonomy(getLocalStorage()?.getItem(DEFAULT_AUTONOMY_STORAGE_KEY)) ??
      FIRST_RUN_DEFAULT_AUTONOMY
    );
  } catch {
    return FIRST_RUN_DEFAULT_AUTONOMY;
  }
}

export function saveDefaultAutonomy(level: Autonomy): void {
  try {
    getLocalStorage()?.setItem(DEFAULT_AUTONOMY_STORAGE_KEY, level);
  } catch {
    /* ignore */
  }
}
