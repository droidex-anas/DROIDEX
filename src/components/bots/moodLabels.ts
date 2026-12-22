import type { BotMood } from '@droidex/protocol';

/** How each mood is said in words: an avatar's label, and beside it in lists. */
export const MOOD_LABEL: Record<BotMood, string> = {
  idle: 'available',
  thinking: 'thinking',
  working: 'working',
  stuck: 'stuck',
  scouting: 'looking around',
  waiting: 'waiting',
  needs_you: 'waiting on you',
  done: 'finished',
  asleep: 'asleep',
};
