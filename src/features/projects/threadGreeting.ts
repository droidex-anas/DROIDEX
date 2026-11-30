import { formatDuration } from '../usage/usageCopy';
import type { ProjectView } from '@droidex/protocol';

const SECOND = 1_000;
const MINUTE = 60_000;
const HOUR = 3_600_000;

/** Time the project's conversations have spent mid-turn; idle stretches never count. */
export function projectWorkedMs(
  project: Pick<ProjectView, 'workedMs' | 'workingSince'>,
  now: number,
): number {
  const running = project.workingSince === undefined ? 0 : Math.max(0, now - project.workingSince);
  return (project.workedMs ?? 0) + running;
}

/** A running clock: seconds while it is short, so the count visibly moves. */
export function liveWorkTime(ms: number): string {
  if (ms < MINUTE) return `${String(Math.floor(ms / SECOND))}s`;
  if (ms >= HOUR) return formatDuration(ms);
  const seconds = Math.floor((ms % MINUTE) / SECOND);
  return `${String(Math.floor(ms / MINUTE))}m ${String(seconds).padStart(2, '0')}s`;
}

/** Settled work time for a line that refreshes slowly, or nothing before any. */
export function workedLabel(ms: number): string {
  if (ms <= 0) return '';
  return ms < MINUTE ? 'Under a minute of work' : `${formatDuration(ms)} of work`;
}

export function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${String(count)} ${many}`;
}
