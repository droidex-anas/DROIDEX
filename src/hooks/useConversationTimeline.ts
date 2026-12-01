import { useEffect, useMemo, useRef } from 'react';
import type { FeedItem } from '../components/chatFeed';
import { promptAnchorsFromItems, type ConversationAnchor } from '../components/chatFeedTurns';
import type { TranscriptEvent } from '@droidex/protocol';
import type { SessionRestoreStatus } from './storeChildSession';

const TIMELINE_TARGET_ANCHORS = 12;
const TIMELINE_CAPACITY_BLOCK_LIMIT = 100;
const NO_TIMELINE_ANCHORS: ConversationAnchor[] = [];

export interface TimelineAnchorProjection {
  conversationKey: string | null;
  latestPromptEvent: TranscriptEvent | undefined;
  anchors: ConversationAnchor[];
}

function latestPromptIn(feedItems: FeedItem[]): TranscriptEvent | undefined {
  for (let index = feedItems.length - 1; index >= 0; index -= 1) {
    const item = feedItems[index];
    if (item.type === 'message' && item.event.author === 'user') return item.event;
  }
  return undefined;
}

// The prompt nearest the reading position, found through virtual row offsets
// rather than mounted DOM rows. Binary search keeps this cheap in long chats;
// unmeasured rows use the virtualizer's current estimates until it refines them.
export function activeTimelineAnchorId({
  anchors,
  scrollTop,
  viewportHeight,
  rowContentOffset,
}: {
  anchors: readonly ConversationAnchor[];
  scrollTop: number;
  viewportHeight: number;
  rowContentOffset: (anchorId: string) => number | undefined;
}): string | null {
  if (anchors.length === 0) return null;
  const tolerance = 1;
  const bandStart = scrollTop - tolerance;
  const bandEnd = scrollTop + viewportHeight * 0.35;
  let low = 0;
  let high = anchors.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const anchor = anchors.at(middle);
    if (!anchor) return null;
    const offset = rowContentOffset(anchor.id);
    if (offset === undefined) return null;
    if (offset < bandStart) low = middle + 1;
    else high = middle;
  }

  const firstInBand = anchors.at(low);
  if (firstInBand) {
    const offset = rowContentOffset(firstInBand.id);
    if (offset === undefined) return null;
    if (offset <= bandEnd) return firstInBand.id;
  }
  return (low > 0 ? anchors.at(low - 1) : anchors.at(0))?.id ?? null;
}

export function projectTimelineAnchors(
  previous: TimelineAnchorProjection | undefined,
  {
    conversationKey,
    feedItems,
    projectionMode,
  }: {
    conversationKey: string | null;
    feedItems: FeedItem[];
    projectionMode: 'full' | 'incremental' | 'prepend';
  },
): TimelineAnchorProjection {
  // A prepend leaves the loaded suffix untouched. Parse only the older prefix
  // and retain every existing anchor object, so the rail does not rebuild or
  // remount the ticks the reader can already see.
  if (
    projectionMode === 'prepend' &&
    previous?.conversationKey === conversationKey &&
    previous.anchors.length > 0
  ) {
    const firstRetainedId = previous.anchors[0]?.id;
    let retainedIndex = -1;
    for (let index = 0; index < feedItems.length; index += 1) {
      const item = feedItems[index];
      if (item.type === 'message' && item.event.author === 'user' && item.key === firstRetainedId) {
        retainedIndex = index;
        break;
      }
    }
    if (retainedIndex >= 0) {
      return {
        conversationKey,
        latestPromptEvent: previous.latestPromptEvent,
        anchors: [
          ...promptAnchorsFromItems(feedItems.slice(0, retainedIndex)),
          ...previous.anchors,
        ],
      };
    }
  }

  const latestPromptEvent = latestPromptIn(feedItems);

  // Incremental projection can only change the transcript tail. If the latest
  // user event is still the same object, every timeline id and label is still
  // identical, so long-running assistant output reuses the complete anchor set.
  if (
    projectionMode === 'incremental' &&
    previous?.conversationKey === conversationKey &&
    previous.latestPromptEvent === latestPromptEvent
  ) {
    return previous;
  }

  return {
    conversationKey,
    latestPromptEvent,
    anchors: promptAnchorsFromItems(feedItems),
  };
}

export function restoreStatusForConversationTimeline(
  restoreStatus: SessionRestoreStatus | undefined,
  restorationEnabled: boolean,
): SessionRestoreStatus {
  return restoreStatus ?? (restorationEnabled ? 'loading' : 'loaded');
}

export function shouldPrimeConversationTimeline({
  isViewingChildSession,
  anchorCount,
  targetAnchorCount,
  restoreStatus,
  isTranscriptWindowAtCapacity = false,
}: {
  isViewingChildSession: boolean;
  anchorCount: number;
  targetAnchorCount: number;
  restoreStatus: SessionRestoreStatus | undefined;
  isTranscriptWindowAtCapacity?: boolean;
}): boolean {
  return (
    !isViewingChildSession &&
    anchorCount < targetAnchorCount &&
    restoreStatus !== 'loaded' &&
    restoreStatus !== 'failed' &&
    !isTranscriptWindowAtCapacity
  );
}

export function rememberTimelineCapacityBlock(
  blockedConversationKeys: ReadonlySet<string>,
  conversationKey: string | null,
  isTranscriptWindowAtCapacity: boolean,
): ReadonlySet<string> {
  if (
    !conversationKey ||
    !isTranscriptWindowAtCapacity ||
    blockedConversationKeys.has(conversationKey)
  ) {
    return blockedConversationKeys;
  }
  const next = new Set(blockedConversationKeys);
  next.add(conversationKey);
  if (next.size > TIMELINE_CAPACITY_BLOCK_LIMIT) {
    const [oldestConversationKey] = next;
    if (oldestConversationKey) next.delete(oldestConversationKey);
  }
  return next;
}

export function useConversationTimeline({
  feedItems,
  projectionMode,
  isViewingChildSession,
  conversationKey,
  historyAppSessionId,
  olderCursor,
  isLoadingOlder,
  isTranscriptWindowAtCapacity,
  restoreStatus,
}: {
  feedItems: FeedItem[];
  projectionMode: 'full' | 'incremental' | 'prepend';
  isViewingChildSession: boolean;
  conversationKey: string | null;
  historyAppSessionId: string | undefined;
  olderCursor: string | undefined;
  isLoadingOlder: boolean;
  isTranscriptWindowAtCapacity: boolean;
  restoreStatus: SessionRestoreStatus | undefined;
}): {
  timelineAnchors: ReturnType<typeof promptAnchorsFromItems>;
  isAutoPagingOlderHistory: boolean;
} {
  // Every loaded prompt gets a tick so the rail mirrors the whole reachable
  // thread; the rail itself scrolls once the tick list outgrows its gutter.
  // The streaming turn keeps the reply preview it had at the last full
  // projection until the next prompt rebuilds the anchors.
  // Render only reads the projection; the committed ref update happens in the
  // effect below, and a child view commits undefined to clear it.
  const anchorProjectionRef = useRef<TimelineAnchorProjection | undefined>(undefined);
  const anchorProjection = useMemo(() => {
    if (isViewingChildSession) return undefined;
    return projectTimelineAnchors(anchorProjectionRef.current, {
      conversationKey,
      feedItems,
      projectionMode,
    });
  }, [conversationKey, feedItems, isViewingChildSession, projectionMode]);
  useEffect(() => {
    anchorProjectionRef.current = anchorProjection;
  }, [anchorProjection]);
  const timelineAnchors = anchorProjection?.anchors ?? NO_TIMELINE_ANCHORS;
  const capacityBlockedConversationsRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    capacityBlockedConversationsRef.current = rememberTimelineCapacityBlock(
      capacityBlockedConversationsRef.current,
      conversationKey,
      isTranscriptWindowAtCapacity,
    );
  }, [conversationKey, isTranscriptWindowAtCapacity]);
  const isTimelineCapacityBlocked =
    isTranscriptWindowAtCapacity ||
    Boolean(conversationKey && capacityBlockedConversationsRef.current.has(conversationKey));
  const isTimelinePriming = shouldPrimeConversationTimeline({
    isViewingChildSession,
    anchorCount: timelineAnchors.length,
    targetAnchorCount: TIMELINE_TARGET_ANCHORS,
    restoreStatus,
    isTranscriptWindowAtCapacity: isTimelineCapacityBlocked,
  });
  return {
    timelineAnchors,
    isAutoPagingOlderHistory:
      isTimelinePriming &&
      !!historyAppSessionId &&
      !!olderCursor &&
      !isLoadingOlder &&
      restoreStatus !== 'failed',
  };
}
