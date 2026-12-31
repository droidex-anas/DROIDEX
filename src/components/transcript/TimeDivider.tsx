import { useContext } from 'react';
import { useRelativeTimeNow } from '../../hooks/useRelativeTimeNow';
import { startsTurn, type FeedItem } from '../chatFeed';
import { tailTimestamp } from '../chatFeedTurns';
import { MessageBubble } from './messageBubble';
import { formatTurnBreakTime, isTurnBreak } from './messageTime';

const detailFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' });

// How far back to look for the previous turn's last activity: its rows are not
// in time order (a browser card can follow the answer), so take the latest.
const LOOK_BACK_ROWS = 6;

// When the prompt at `index` opens a turn worth dating, its time.
export function turnBreakTime(items: ArrayLike<FeedItem>, index: number): number | undefined {
  const item = items[index];
  if (index === 0 || item.type !== 'message' || !startsTurn(item.event)) return undefined;
  let latest: number | undefined;
  for (let back = index - 1; back >= Math.max(0, index - LOOK_BACK_ROWS); back -= 1) {
    const row = items[back];
    const ts = tailTimestamp(row);
    if (ts !== undefined && (latest === undefined || ts > latest)) latest = ts;
    if (row.type === 'message' && startsTurn(row.event)) break;
  }
  return latest !== undefined && isTurnBreak(item.event.ts, latest) ? item.event.ts : undefined;
}

// A centred, quiet time between two turns. It keeps reading right while the
// window stays open, so "Today" turns into "Yesterday" after midnight.
export function TimeDivider({ ts }: { ts: number }) {
  const now = useRelativeTimeNow();
  const messaging = useContext(MessageBubble) !== null;
  return (
    <div role="separator" className={`flex justify-center ${messaging ? 'pb-4' : 'py-3'}`}>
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
