import { useRelativeTimeNow } from '../../../hooks/useRelativeTimeNow';
import { useSecondClock } from '../../../hooks/useSecondClock';

export type WinterSeason = 'christmas' | 'new-year';

/** Christmas from 1 to 30 December, New Year from 31 December to 6 January. */
export function winterSeason(date: Date): WinterSeason | null {
  const month = date.getMonth();
  const day = date.getDate();
  if (month === 11) return day === 31 ? 'new-year' : 'christmas';
  return month === 0 && day <= 6 ? 'new-year' : null;
}

/** The local time, kept fresh while a window stays open: to the second on 31 December. */
export function useSeasonTime(): Date {
  const now = useRelativeTimeNow();
  const date = new Date(now);
  const counting = date.getMonth() === 11 && date.getDate() === 31;
  const second = useSecondClock(counting);
  return counting ? new Date(second) : date;
}
