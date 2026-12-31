import { memo, useContext, useEffect, useRef } from 'react';

import { feedRowId } from '../hooks/conversationViewportAnchor';
import {
  feedRowReachClassName,
  useTranscriptReachChrome,
} from '../features/transcript-reach/transcriptReachContext';
import { hasAppBlock } from '../lib/appBlocks';
import { FeedItemView, feedItemPropsEqual, type FeedItemViewProps } from './chat';
import { Button } from './ui/Button';
import { ProjectUserWords } from '../features/projects/projectUserWords';
import { chatNotices } from './transcript/chatNoticeText';
import { MessageBubble } from './transcript/messageBubble';
import { ProjectTranscript } from './transcript/projectTranscript';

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
  // Where a chat reads as messages, all of them are the same row gap apart.
  const messaging = useContext(MessageBubble) !== null;
  const animate = useRef(animateOnMount).current;
  useEffect(() => {
    if (animate) onEnter?.(item.key);
  }, [animate, onEnter, item.key]);
  const isPrompt =
    (item.type === 'message' && item.event.author === 'user') || item.type === 'turn_skeleton';
  const notice = useProjectNotice(item, itemProps.inProject === true);
  const hasAir = !notice && !messaging;
  const opensTurn = isPrompt && hasAir;
  const isMessage = (item.type === 'message' || item.type === 'turn_skeleton') && hasAir;
  const isWideAppResponse =
    item.type === 'message' && item.event.author !== 'user' && hasAppBlock(item.event.text ?? '');
  let entrance = 'feed-row-quiet';
  if (animate && isPrompt) entrance = 'prompt-enter';
  // There an answer comes in the bubble that said it was at work.
  else if (animate && !messaging) entrance = 'feed-row-enter';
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
      // clearance from whatever follows. A teammate's answer comes in where its
      // line stood, so it has none.
      className={`mx-auto min-w-0 has-[[data-answer]]:py-0 ${isWideAppResponse ? 'max-w-4xl' : 'max-w-transcript'} ${
        opensTurn ? (followsTurn ? 'pt-10' : 'pt-2') : ''
      } ${isMessage ? 'pb-2' : ''} ${entrance} ${reachClass}`}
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

// In a Project, only the user's own words open a turn: what DROIDEX passes
// on, a worker's report or an answer, sits in the conversation's flow.
function useProjectNotice(item: FeedItemViewProps['item'], inProject: boolean): boolean {
  const project = useContext(ProjectTranscript);
  const userWords = useContext(ProjectUserWords);
  if (!inProject || item.type !== 'message' || item.event.author !== 'user') return false;
  const notices = chatNotices(item.event.text, project?.notices);
  return (
    notices?.every((notice) => notice.from !== 'user' || Boolean(userWords?.(notice.body))) ?? false
  );
}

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
