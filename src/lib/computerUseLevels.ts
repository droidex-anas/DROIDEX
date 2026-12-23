import type { ComputerUseLevel } from '@droidex/protocol';

/** What agents may do in an app without asking, as Settings and the chat both say it. */
export const LEVELS: readonly { value: ComputerUseLevel; label: string }[] = [
  { value: 'ask', label: 'Ask first' },
  { value: 'read', label: 'Read only' },
  { value: 'click', label: 'Click' },
  { value: 'full', label: 'Full access' },
];

export const MEANING: Record<ComputerUseLevel, string> = {
  ask: 'Agents ask you before each step',
  read: 'Agents can read it and take screenshots',
  click: 'Agents can read, click and scroll',
  full: 'Agents can read, click and type',
};

export function levelLabel(level: ComputerUseLevel): string {
  return LEVELS.find(({ value }) => value === level)?.label ?? level;
}
