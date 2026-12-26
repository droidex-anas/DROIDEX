import type { Autonomy, ProviderKind } from '@droidex/protocol';
import { getLocalStorage } from './localStorage';

// The five autonomy levels are the app's permission modes, in one
// vocabulary every harness speaks. The persisted app default lives in
// localStorage, initializes on first run, and is edited only from Settings;
// per-draft and per-session values never rewrite it.

export const AUTONOMY_LEVELS: readonly Autonomy[] = ['off', 'low', 'medium', 'high', 'bypass'];

export const FIRST_RUN_DEFAULT_AUTONOMY: Autonomy = 'medium';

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
  bypass: 'Skip all permission checks and safety prompts.',
};

// What the chosen mode means on the chat's own harness, where the harness
// makes it mean something in particular. Absent when it means nothing extra,
// so the menu never invents a consequence to fill the line.
const DEVIN_EDITS_CONSEQUENCE =
  'Devin accepts file edits in both modes; it has no mode that asks before edits.';
const OPENCODE_EDITS_CONSEQUENCE =
  'OpenCode auto-approves file edits; commands and other actions still ask.';

const AUTONOMY_CONSEQUENCES: Partial<Record<ProviderKind, Partial<Record<Autonomy, string>>>> = {
  claude: {
    medium: "Auto uses Claude Code's classifier.",
  },
  devin: {
    off: DEVIN_EDITS_CONSEQUENCE,
    low: DEVIN_EDITS_CONSEQUENCE,
  },
  opencode: {
    off: 'OpenCode asks before file edits and commands.',
    low: OPENCODE_EDITS_CONSEQUENCE,
    medium: OPENCODE_EDITS_CONSEQUENCE,
    high: 'OpenCode auto-approves file edits and commands; mode switches still ask.',
    bypass:
      'OpenCode auto-approves file edits, commands, and other tool calls; mode switches still ask.',
  },
  droid: {
    high: "Droid's safety checks can still ask.",
    bypass: "Skips Droid's permission and safety checks; plans and missions still ask.",
  },
};

export function autonomyConsequence(
  provider: ProviderKind | undefined,
  level: Autonomy,
): string | undefined {
  if (!provider) return undefined;
  if (provider === 'codex') return 'Approvals update now; native sandbox changes on the next turn.';
  return AUTONOMY_CONSEQUENCES[provider]?.[level];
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

// Missions drive the product's most autonomous behavior, so starting one
// requires High autonomy; anything lower is an explicit user choice to make.
export function missionStartAllowed(level: Autonomy): boolean {
  return level === 'high' || level === 'bypass';
}
