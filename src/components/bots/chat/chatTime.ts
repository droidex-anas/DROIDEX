// How the bot's chat and panel say when something happened, as Messages does.

import { startOfDay } from './reminderDays';

const TIME = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
export const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const FULL_DATE = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

/** Rounded, since a day the clocks change in is an hour shorter or longer. */
function daysBetween(from: number, to: number): number {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / 86_400_000);
}

export function formatTime(at: number): string {
  return TIME.format(at);
}

/** "Today", "Yesterday", a weekday within the week, then a date. */
export function dayName(at: number, now = Date.now()): string {
  const daysAgo = daysBetween(at, now);
  if (daysAgo <= 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  if (daysAgo < 7) return WEEKDAY.format(at);
  return DATE.format(at);
}

/** When a text was read: "2:03 PM" today, then "Yesterday", a weekday or a date. */
export function readTime(at: number): string {
  const day = dayName(at);
  return day === 'Today' ? formatTime(at) : day;
}

/** When something still to come happens: "Today 6:00 PM", "Thursday 9:00 AM", then a date. */
export function comingTime(at: number, now = Date.now()): string {
  const daysAhead = daysBetween(now, at);
  if (daysAhead <= 0) return `Today ${formatTime(at)}`;
  if (daysAhead === 1) return `Tomorrow ${formatTime(at)}`;
  return `${(daysAhead < 7 ? WEEKDAY : DATE).format(at)} ${formatTime(at)}`;
}

/** A day of the calendar: "Today", "Tomorrow", then "Friday, December 26". */
export function dayTitle(day: Date, now = Date.now()): string {
  const daysAhead = daysBetween(now, day.getTime());
  if (daysAhead === 0) return 'Today';
  return daysAhead === 1 ? 'Tomorrow' : FULL_DATE.format(day);
}

/** Newest first, under the day each happened. */
export function groupByDay<T extends { at: number }>(
  entries: readonly T[],
): { day: string; entries: T[] }[] {
  const now = Date.now();
  const groups: { day: string; entries: T[] }[] = [];
  for (const entry of [...entries].sort((a, b) => b.at - a.at)) {
    const day = dayName(entry.at, now);
    const group = groups.at(-1);
    if (group?.day === day) group.entries.push(entry);
    else groups.push({ day, entries: [entry] });
  }
  return groups;
}
