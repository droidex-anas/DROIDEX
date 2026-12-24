import type { BotReminder, BotReminderRepeat } from '@droidex/protocol';
import type { BotRecord, BotWatch } from './botStore.js';

type TimeWatch = Extract<BotWatch, { kind: 'time' }>;
type Routine = NonNullable<TimeWatch['repeat']>;

const MINUTE_MS = 60_000;

/** What comes back every so many minutes, or at the local time of day that `at` has. */
export function routine(at: number, repeat: BotReminderRepeat): Routine {
  if (typeof repeat === 'number') return { everyMinutes: repeat };
  const first = new Date(at);
  return { every: repeat, minute: first.getHours() * 60 + first.getMinutes() };
}

function repeatOf(repeat: Routine): BotReminderRepeat {
  return 'everyMinutes' in repeat ? repeat.everyMinutes : repeat.every;
}

/** When a reminder is due after `now`, unless this was its last time. */
export function nextTime({ at, repeat, until }: TimeWatch, now: number): number | undefined {
  const next = repeat && nextOccurrence(at, repeat, now);
  return next === undefined || (until !== undefined && next > until) ? undefined : next;
}

/** How often a reminder comes back and when it stops, in words. */
export function rhythmNote({ repeat, until }: TimeWatch): string {
  if (!repeat) return '';
  const rhythm =
    'everyMinutes' in repeat ? `every ${String(repeat.everyMinutes)} minutes` : repeat.every;
  return ` (${rhythm}${until === undefined ? '' : ` until ${localTime(until)}`})`;
}

/** The routine's next time after `now`. A computer that was off or asleep gets one, not each it missed. */
export function nextOccurrence(at: number, repeat: Routine, now: number): number {
  if ('everyMinutes' in repeat) {
    const step = repeat.everyMinutes * MINUTE_MS;
    return at + step * (Math.floor((now - at) / step) + 1);
  }
  const { every, minute } = repeat;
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
      const { watchId: id, at, repeat, until, title, reason: text, commitmentId } = watch;
      return [
        {
          id,
          at,
          ...(title && { title }),
          text,
          ...(repeat && { repeat: repeatOf(repeat) }),
          ...(until !== undefined && { until }),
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
