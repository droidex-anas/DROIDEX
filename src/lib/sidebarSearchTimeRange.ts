export type SidebarSearchTimeRange = '7d' | '30d' | 'all';

const DAY_MS = 24 * 60 * 60 * 1_000;

export const SIDEBAR_SEARCH_TIME_RANGE_STORAGE_KEY = 'droid-sidebar-search-time-range';

export const SIDEBAR_SEARCH_TIME_RANGES: readonly {
  value: SidebarSearchTimeRange;
  label: string;
}[] = [
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All time' },
];

export function readSidebarSearchTimeRange(): SidebarSearchTimeRange {
  try {
    const raw = localStorage.getItem(SIDEBAR_SEARCH_TIME_RANGE_STORAGE_KEY);
    if (raw === '7d' || raw === '30d' || raw === 'all') return raw;
  } catch {
    // Storage may be unavailable in restricted contexts; fall back to default.
  }
  return '7d';
}

export function writeSidebarSearchTimeRange(range: SidebarSearchTimeRange): void {
  try {
    localStorage.setItem(SIDEBAR_SEARCH_TIME_RANGE_STORAGE_KEY, range);
  } catch {
    // Best-effort preference persistence.
  }
}

export function sidebarSearchMinTs(range: SidebarSearchTimeRange, now: number): number | undefined {
  if (range === '7d') return Math.max(0, Math.floor(now - 7 * DAY_MS));
  if (range === '30d') return Math.max(0, Math.floor(now - 30 * DAY_MS));
  return undefined;
}

export function nextWiderSearchTimeRange(
  range: SidebarSearchTimeRange,
): { range: SidebarSearchTimeRange; label: string } | null {
  if (range === '7d') return { range: '30d', label: 'Search 30 days' };
  if (range === '30d') return { range: 'all', label: 'Search all time' };
  return null;
}

export function sidebarSearchEmptyMessage(
  range: SidebarSearchTimeRange,
  hasQuery: boolean,
): string {
  if (!hasQuery) return 'No sessions found';
  if (range === '7d') return 'No matches in the last 7 days';
  if (range === '30d') return 'No matches in the last 30 days';
  return 'No sessions found';
}
