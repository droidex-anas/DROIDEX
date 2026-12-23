import type { BotReminder, BotReminderRepeat } from '@droidex/protocol';
import type { BotRecord, BotWatch } from './botStore.js';

type Routine = NonNullable<Extract<BotWatch, { kind: 'time' }>['repeat']>;

/** What comes back at the local time of day that `at` has. */
export function routine(at: number, every: BotReminderRepeat): Routine {
  const first = new Date(at);
  return { every, minute: first.getHours() * 60 + first.getMinutes() };
}

/** The routine's next time after `now`. */
export function nextOccurrence(at: number, { every, minute }: Routine, now: number): number {
  const next = new Date(at);
  const step = every === 'weekly' ? 7 : 1;
  const isWeekend = () => next.getDay() === 0 || next.getDay() === 6;
  do {
    next.setDate(next.getDate() + step);
    // Set for each day, since a clock change can move the time on one day only.
    next.setHours(0, minute, 0, 0);
  } while (next.getTime() <= now || (every === 'weekdays' && isWeekend()));
  return next.getTime();
}

export function reminderKey(watchId: string): string {
  return `watch:${watchId}`;
}

/** Takes reminders away, and what came due of them that Home has not been given yet. */
export function removeReminders(
  draft: BotRecord,
  matches: (watch: Extract<BotWatch, { kind: 'time' }>) => boolean,
): void {
  const keys = new Set<string>();
  draft.watches = draft.watches.filter((watch) => {
    if (watch.kind !== 'time' || !matches(watch)) return true;
    keys.add(reminderKey(watch.watchId));
    return false;
  });
  draft.inbox = draft.inbox.filter(({ key }) => key === undefined || !keys.has(key));
}

/** What Bot set itself to come back to, and what came due that it does not have yet, the next one first. */
export function reminderRows({ watches }: Pick<BotRecord, 'watches'>): BotReminder[] {
  return watches
    .flatMap((watch) => {
      if (watch.kind !== 'time') return [];
      const { watchId: id, at, repeat, reason: text, commitmentId } = watch;
      return [
        {
          id,
          at,
          text,
          ...(repeat && { repeat: repeat.every }),
          ...(commitmentId && { commitmentId }),
        },
      ];
    })
    .sort((left, right) => left.at - right.at);
}

/** A time as the user's clock shows it, with its zone. */
export function localTime(time: number): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const shown = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short' });
  return `${shown.format(time)} (${zone})`;
}
