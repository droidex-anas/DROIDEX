import { memo, useEffect, useRef } from 'react';

import { feedRowId } from '../hooks/conversationViewportAnchor';
import {
  feedRowReachClassName,
  useTranscriptReachChrome,
} from '../features/transcript-reach/transcriptReachContext';
import { isThreadReport } from '../features/projects/threadNotices';
import { hasAppBlock } from './appBlockRuntime';
import { FeedItemView, feedItemPropsEqual, type FeedItemViewProps } from './chat';
import { Button } from './ui/Button';

interface FeedRowProps extends FeedItemViewProps {
  animateOnMount: boolean;
  onEnter?: (key: string) => void;
  // The row opens a turn right under the one before it, so it keeps the wide
  // gap that sets one exchange apart from the next. The chat's first prompt
  // and a prompt under a time divider have their air already.
  followsTurn?: boolean;
}

export function areFeedRowPropsEqual(previous: FeedRowProps, next: FeedRowProps): boolean {
  return (
    previous.onEnter === next.onEnter &&
    previous.followsTurn === next.followsTurn &&
    feedItemPropsEqual(previous, next)
  );
}

export const FeedRow = memo(function FeedRow(props: FeedRowProps) {
  const { animateOnMount, onEnter, followsTurn = false, ...itemProps } = props;
  const { item } = itemProps;
  const animate = useRef(animateOnMount).current;
  useEffect(() => {
    if (animate) onEnter?.(item.key);
  }, [animate, onEnter, item.key]);
  const isPrompt =
    (item.type === 'message' && item.event.author === 'user') || item.type === 'turn_skeleton';
  const isMessage = item.type === 'message' || item.type === 'turn_skeleton';
  const isWideAppResponse =
    item.type === 'message' && item.event.author !== 'user' && hasAppBlock(item.event.text ?? '');
  let entranceClass = isPrompt ? 'prompt-enter' : 'feed-row-enter';
  // A thread's report arrives from the side, not out of the composer.
  if (item.type === 'message' && item.event.author === 'user' && isThreadReport(item.event.text)) {
    entranceClass = 'bubble-enter';
  }
  const rowId = feedRowId(item);
  const reach = useTranscriptReachChrome();
  const reachClass = feedRowReachClassName({
    rowId,
    itemKey: item.key,
    activeRowId: reach.activeRowId,
    matchRowIds: reach.matchRowIds,
    rangeStartKey: reach.rangeStartKey,
    rangeEndKey: reach.rangeEndKey,
  });
  const hit = feedRowHitKind(rowId, reach.activeRowId, reach.matchRowIds);

  return (
    <div
      data-feed-row-id={rowId}
      data-anchor-id={
        isPrompt
          ? item.type === 'turn_skeleton'
            ? item.outline.promptEventId
            : item.key
          : undefined
      }
      data-transcript-find-hit={hit}
      // A prompt opens a turn, so it carries air above the shared row gap and
      // the transcript reads as exchanges, not as a flat list. A message also
      // keeps air below: a prompt's copy control sits in the gap and needs
      // clearance from whatever follows.
      className={`mx-auto min-w-0 ${isWideAppResponse ? 'max-w-4xl' : 'max-w-transcript'} ${
        isPrompt ? (followsTurn ? 'pt-10' : 'pt-2') : ''
      } ${isMessage ? 'pb-2' : ''} ${animate ? entranceClass : ''} ${reachClass}`}
    >
      {reach.rangeSelecting && (
        <Button
          size="sm"
          data-testid="transcript-range-row"
          aria-label="Select this row for range copy"
          onClick={() => {
            reach.onSelectRangeRow(item.key);
          }}
          className="mb-1"
        >
          {rangeRowLabel(item.key, reach.rangeStartKey, reach.rangeEndKey)}
        </Button>
      )}
      <FeedItemView {...itemProps} />
    </div>
  );
}, areFeedRowPropsEqual);

function feedRowHitKind(
  rowId: string,
  activeRowId: string | null,
  matchRowIds: ReadonlySet<string>,
): 'active' | 'match' | undefined {
  if (activeRowId === rowId) return 'active';
  if (matchRowIds.has(rowId)) return 'match';
  return undefined;
}

function rangeRowLabel(
  itemKey: string,
  rangeStartKey: string | null,
  rangeEndKey: string | null,
): string {
  if (rangeStartKey === itemKey) return 'Range start';
  if (rangeEndKey === itemKey) return 'Range end';
  return 'Add to range';
}
