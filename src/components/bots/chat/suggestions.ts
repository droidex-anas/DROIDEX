import type { BotSnapshot } from '@droidex/protocol';
import { isOpen } from './doing';
import type { ThreadEntry } from './thread';

const JUST_DONE_MS = 30 * 60 * 1000;
const GETTING_STARTED = [
  'What can you do?',
  'Look at my open pull requests',
  'Find something worth fixing',
];

/**
 * What you might say next, over the field. Read from what is going on, so
 * there is nothing when there is nothing obvious to say.
 */
export function suggestionsFor(
  snapshot: BotSnapshot,
  entries: readonly ThreadEntry[],
  now = Date.now(),
): string[] {
  const { home, paused, decisions, activity } = snapshot;
  if (paused || home.busy || home.waiting?.what === 'all' || decisions.some(isOpen)) return [];
  const asked = entries.filter((entry) => entry.kind === 'yours').length;
  // The first text is the welcome's hello.
  if (asked <= 1 && activity.length === 0) return GETTING_STARTED;
  const last = entries.findLast(({ kind }) => kind === 'bots' || kind === 'yours');
  if (last?.kind === 'bots' && last.message.text.trimEnd().endsWith('?')) return [];
  if (activity.some(({ status }) => status === 'running'))
    return ['How’s it going?', 'Anything you need from me?'];
  const done = activity.find(
    ({ status, changedAt }) => status === 'verified' && now - changedAt < JUST_DONE_MS,
  );
  return done ? ['What changed?', 'What’s next?'] : [];
}
