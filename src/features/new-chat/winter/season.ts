export type WinterSeason = 'christmas' | 'new-year';

/** Christmas from 1 to 30 December, New Year from 31 December to 6 January. */
export function winterSeason(date: Date): WinterSeason | null {
  const month = date.getMonth();
  const day = date.getDate();
  if (month === 11) return day === 31 ? 'new-year' : 'christmas';
  return month === 0 && day <= 6 ? 'new-year' : null;
}
