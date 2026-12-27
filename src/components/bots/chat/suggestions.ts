import type { BotSnapshot, BotSuggestedTask } from '@droidex/protocol';
import { isOpen } from './doing';
import type { ThreadEntry } from './thread';

const MOST = 3;
const JUST_DONE_MS = 30 * 60 * 1000;
const GETTING_STARTED = [
  'What can you do?',
  'Look at my open pull requests',
  'Find something worth fixing',
];

export interface Bubble {
  text: string;
  /** Handed over with its brief instead of sent as words. */
  task?: BotSuggestedTask;
}

/**
 * What you might say next, over the field: the answers guessed for what Bot
 * said last, or else what goes with how things stand. A task DROIDEX found
 * joins them when it is urgent, or when there is nothing else to say.
 */
export function bubblesFor(
  snapshot: BotSnapshot,
  entries: readonly ThreadEntry[],
  predictions: readonly string[],
  tasks: readonly BotSuggestedTask[],
): Bubble[] {
  const { home, paused, decisions } = snapshot;
  if (paused || home.busy || home.waiting?.what === 'all' || decisions.some(isOpen)) return [];
  const last = entries.findLast(({ kind }) => kind === 'bots' || kind === 'yours');
  const isAsking = last?.kind === 'bots' && last.message.text.trimEnd().endsWith('?');
  // Only a guess has read the question.
  if (isAsking && predictions.length === 0) return [];
  const said = predictions.length > 0 ? predictions : inPlace(snapshot, entries);
  const found =
    said.length > 0 ? tasks.filter((task) => task.isUrgent).slice(0, 1) : tasks.slice(0, 2);
  return [
    ...said.slice(0, MOST - found.length).map((text) => ({ text })),
    ...found.map((task) => ({ text: task.title, task })),
  ];
}

/** What anyone would say as things stand. */
function inPlace({ activity }: BotSnapshot, entries: readonly ThreadEntry[]): readonly string[] {
  const asked = entries.filter((entry) => entry.kind === 'yours').length;
  // The first text is the welcome's hello.
  if (asked <= 1 && activity.length === 0) return GETTING_STARTED;
  if (activity.some(({ working }) => working))
    return ['How’s it going?', 'Anything you need from me?'];
  const done = activity.find(
    ({ status, changedAt }) => status === 'verified' && Date.now() - changedAt < JUST_DONE_MS,
  );
  return done ? ['What changed?', 'What’s next?'] : [];
}
