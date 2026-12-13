import { useRelativeTimeNow } from '../../hooks/useRelativeTimeNow';
import { startsTurn, type FeedItem } from '../chatFeed';
import { tailTimestamp } from '../chatFeedTurns';
import { formatTurnBreakTime, isTurnBreak } from './messageTime';

const detailFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' });

// How far back to look for the previous timestamp: a turn's fold and its
// changes row carry none, so the answer before them is a few rows up.
const LOOK_BACK_ROWS = 6;

// When the prompt at `index` opens a turn worth dating, its time.
export function turnBreakTime(items: ArrayLike<FeedItem>, index: number): number | undefined {
  const item = items[index];
  if (index === 0 || item.type !== 'message' || !startsTurn(item.event)) return undefined;
  for (let back = index - 1; back >= Math.max(0, index - LOOK_BACK_ROWS); back -= 1) {
    const previousTs = tailTimestamp(items[back]);
    if (previousTs === undefined) continue;
    return isTurnBreak(item.event.ts, previousTs) ? item.event.ts : undefined;
  }
  return undefined;
}

// A centred, quiet time between two turns. It keeps reading right while the
// window stays open, so "Today" turns into "Yesterday" after midnight.
export function TimeDivider({ ts }: { ts: number }) {
  const now = useRelativeTimeNow();
  return (
    <div role="separator" className="flex justify-center py-3">
      <time
        dateTime={new Date(ts).toISOString()}
        title={detailFormat.format(ts)}
        className="select-none text-caption tabular-nums text-muted"
      >
        {formatTurnBreakTime(ts, now)}
      </time>
    </div>
  );
}
