import type { ComputerUseLevel } from '@droidex/protocol';
import en from './locales/en/permissions.json';

/** What agents may do in an app without asking, as Settings and the chat both say it. */
export const LEVELS: readonly { value: ComputerUseLevel; label: string }[] = [
  { value: 'ask', label: en['level.ask'] },
  { value: 'read', label: en['level.read'] },
  { value: 'click', label: en['level.click'] },
  { value: 'full', label: en['level.full'] },
];

export const MEANING: Record<ComputerUseLevel, string> = {
  ask: en['meaning.ask'],
  read: en['meaning.read'],
  click: en['meaning.click'],
  full: en['meaning.full'],
};

export function levelLabel(level: ComputerUseLevel): string {
  return LEVELS.find(({ value }) => value === level)?.label ?? level;
}
