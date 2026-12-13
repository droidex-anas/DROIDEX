const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const monthDayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const fullDateFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

function startOfDay(ts: number): number {
  const day = new Date(ts);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

// Rounded because a day across a DST change is not exactly DAY_MS long.
function daysBefore(ts: number, now: number): number {
  return Math.round((startOfDay(now) - startOfDay(ts)) / DAY_MS);
}

// "Thursday 17:23" within the last week (today included), then "Mar 3, 17:23",
// and the year once it differs from the current one.
export function formatResponseTime(ts: number, now: number): string {
  const time = timeFormat.format(ts);
  if (daysBefore(ts, now) < 7) return `${weekdayFormat.format(ts)} ${time}`;
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear();
  const date = sameYear ? monthDayFormat.format(ts) : fullDateFormat.format(ts);
  return `${date}, ${time}`;
}

// The same time as a divider between turns names the day the way people say
// it: "Today 13:18", "Yesterday 09:02", then as a response time reads.
export function formatTurnBreakTime(ts: number, now: number): string {
  const daysAgo = daysBefore(ts, now);
  if (daysAgo === 0) return `Today ${timeFormat.format(ts)}`;
  if (daysAgo === 1) return `Yesterday ${timeFormat.format(ts)}`;
  return formatResponseTime(ts, now);
}

// A turn is set apart by its time when it starts on another day than the work
// before it, or after the chat was left for an hour.
export function isTurnBreak(ts: number, previousTs: number): boolean {
  return startOfDay(ts) !== startOfDay(previousTs) || ts - previousTs >= HOUR_MS;
}
