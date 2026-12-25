// The days of the bot's calendar, and which of its reminders come on each.

import type { BotReminder } from '@droidex/protocol';

const MINUTE_MS = 60_000;

/** Where weeks start for you: 0 is Sunday. TypeScript does not know this part of Intl yet. */
const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
  getWeekInfo?: () => { firstDay: number };
};
const FIRST_WEEKDAY = (locale.getWeekInfo?.().firstDay ?? 7) % 7;

export function startOfDay(at: number): Date {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day;
}

/** Clocks may change in between, so days are counted, not hours. */
export function addDays(day: Date, count: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + count);
}

/** The days of a week, in your order. */
export function weekDays(): Date[] {
  // Any Sunday will do.
  return Array.from({ length: 7 }, (_, index) => new Date(2023, 0, 1 + FIRST_WEEKDAY + index));
}

/** A month's days, after a gap for each day of its first week that is not in it. */
export function monthDays(month: Date): (Date | null)[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const gap = (first.getDay() - FIRST_WEEKDAY + 7) % 7;
  return [
    ...Array.from({ length: gap }, () => null),
    ...Array.from({ length }, (_, index) => addDays(first, index)),
  ];
}

/** When a reminder first comes on a day, as the bot's backend counts its repeats (sidecar/src/bot/reminders.ts). */
export function timeOn({ at, repeat, until }: BotReminder, day: Date): number | undefined {
  const start = day.getTime();
  const end = addDays(day, 1).getTime();
  if (at >= start && at < end) return at;
  if (at > start || repeat === undefined) return undefined;
  let time: number;
  if (typeof repeat === 'number') {
    const step = repeat * MINUTE_MS;
    time = at + Math.ceil((start - at) / step) * step;
  } else {
    const first = new Date(at);
    const isWeekend = day.getDay() === 0 || day.getDay() === 6;
    if (repeat === 'weekdays' && isWeekend) return undefined;
    if (repeat === 'weekly' && day.getDay() !== first.getDay()) return undefined;
    time = new Date(start).setHours(first.getHours(), first.getMinutes(), 0, 0);
  }
  return time < end && (until === undefined || time <= until) ? time : undefined;
}

export interface Coming {
  reminder: BotReminder;
  at: number;
}

/** What comes on a day, the first one first. */
export function comingOn(reminders: BotReminder[], day: Date): Coming[] {
  return reminders
    .flatMap((reminder) => {
      const at = timeOn(reminder, day);
      return at === undefined ? [] : [{ reminder, at }];
    })
    .sort((a, b) => a.at - b.at);
}
