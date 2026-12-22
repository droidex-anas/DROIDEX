import type { BotReminder, BotReminderRepeat } from '@droidex/protocol';
import type { BotRecord } from './botStore.js';

/** The next time after `now`, at the same local time of day, so a clock change moves nothing. */
export function nextOccurrence(at: number, repeat: BotReminderRepeat, now: number): number {
  const next = new Date(at);
  const step = repeat === 'weekly' ? 7 : 1;
  const isWeekend = () => next.getDay() === 0 || next.getDay() === 6;
  do next.setDate(next.getDate() + step);
  while (next.getTime() <= now || (repeat === 'weekdays' && isWeekend()));
  return next.getTime();
}

/** What Bot set itself to come back to, the next one first. */
export function reminderRows({ watches }: Pick<BotRecord, 'watches'>): BotReminder[] {
  return watches
    .flatMap((watch) => {
      if (watch.kind !== 'time' || watch.state !== 'active') return [];
      const { watchId: id, at, repeat, reason: text, commitmentId } = watch;
      return [{ id, at, text, ...(repeat && { repeat }), ...(commitmentId && { commitmentId }) }];
    })
    .sort((left, right) => left.at - right.at);
}

/** A time as the user's clock shows it, with its zone. */
export function localTime(time: number): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const shown = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short' });
  return `${shown.format(time)} (${zone})`;
}
