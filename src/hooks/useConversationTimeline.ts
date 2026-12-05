import { useEffect, useMemo, useRef } from 'react';
import type { FeedItem } from '../components/chatFeed';
import { promptAnchorsFromItems, type ConversationAnchor } from '../components/chatFeedTurns';
import type { TranscriptEvent } from '@droidex/protocol';

export const MAX_TIMELINE_SLOTS = 24;
const NO_TIMELINE_ANCHORS: ConversationAnchor[] = [];

export interface TimelineSlot {
  slotIndex: number;
  startIndex: number;
  endIndex: number;
}

// Compress arbitrarily long prompt lists into at most maxSlots proportional
// slots so the rail stays compact and never needs its own scrollbar.
export function buildTimelineSlots(
  anchorCount: number,
  maxSlots: number = MAX_TIMELINE_SLOTS,
): TimelineSlot[] {
  if (anchorCount <= 0 || maxSlots <= 0) return [];
  const slotCount = Math.min(anchorCount, maxSlots);
  const slots: TimelineSlot[] = [];
  for (let slotIndex = 0; slotIndex < slotCount; slotIndex += 1) {
    const startIndex = Math.floor((slotIndex * anchorCount) / slotCount);
    const endIndex = Math.max(
      startIndex,
      Math.floor(((slotIndex + 1) * anchorCount) / slotCount) - 1,
    );
    slots.push({ slotIndex, startIndex, endIndex });
  }
  return slots;
}

export function slotIndexForAnchor(
  anchorIndex: number,
  anchorCount: number,
  slotCount: number,
): number {
  if (anchorCount <= 0 || slotCount <= 0) return 0;
  const clamped = Math.max(0, Math.min(anchorCount - 1, anchorIndex));
  return Math.min(slotCount - 1, Math.floor(((clamped + 1) * slotCount - 1) / anchorCount));
}

export function anchorIndexForPointerY(
  clientY: number,
  railTop: number,
  railHeight: number,
  anchorCount: number,
): number {
  if (anchorCount <= 1 || railHeight <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, (clientY - railTop) / railHeight));
  return Math.round(ratio * (anchorCount - 1));
}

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

export function useConversationTimeline({
  feedItems,
  projectionMode,
  isViewingChildSession,
  conversationKey,
}: {
  feedItems: FeedItem[];
  projectionMode: 'full' | 'incremental' | 'prepend';
  isViewingChildSession: boolean;
  conversationKey: string | null;
}): {
  timelineAnchors: ReturnType<typeof promptAnchorsFromItems>;
} {
  // Mirror only the prompts currently loaded in the transcript window; older
  // history loads lazily when the reader scrolls up rather than auto-paging on
  // open, keeping the rail calm and avoiding background prepends.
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
  return {
    timelineAnchors: anchorProjection?.anchors ?? NO_TIMELINE_ANCHORS,
  };
}
