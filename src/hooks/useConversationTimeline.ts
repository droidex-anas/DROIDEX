import { useEffect, useMemo, useRef } from 'react';
import type { FeedItem } from '../components/chatFeed';
import { promptAnchorsFromItems, type ConversationAnchor } from '../components/chatFeedTurns';
import type { TranscriptEvent, TranscriptTurnOutline } from '@droidex/protocol';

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
  turnOutline?: readonly TranscriptTurnOutline[];
  anchors: ConversationAnchor[];
}

const outlineAnchorCache = new WeakMap<
  readonly TranscriptTurnOutline[],
  { anchors: ConversationAnchor[]; ids: Set<string> }
>();

function baseAnchorsForOutline(outline: readonly TranscriptTurnOutline[]): {
  anchors: ConversationAnchor[];
  ids: Set<string>;
} {
  const cached = outlineAnchorCache.get(outline);
  if (cached) return cached;
  const anchors: ConversationAnchor[] = [];
  const ids = new Set<string>();
  for (const entry of outline) {
    ids.add(entry.promptEventId);
    anchors.push({
      id: entry.promptEventId,
      label: entry.label,
      ...(entry.reply !== undefined ? { reply: entry.reply } : {}),
    });
  }
  const built = { anchors, ids };
  outlineAnchorCache.set(outline, built);
  return built;
}

function projectOutlinedTimelineAnchors(
  previous: TimelineAnchorProjection | undefined,
  conversationKey: string | null,
  turnOutline: readonly TranscriptTurnOutline[],
  feedItems: FeedItem[],
): TimelineAnchorProjection {
  const base = baseAnchorsForOutline(turnOutline);
  const latestPromptEvent = latestPromptIn(feedItems);

  // Common case during scrolling and random-access hydration: no new live prompt
  // has been sent past the persisted outline. Reuse the exact cached anchor array
  // so ConversationTimeline never re-renders or reshapes.
  if (!latestPromptEvent || base.ids.has(latestPromptEvent.id)) {
    if (
      previous?.conversationKey === conversationKey &&
      previous.turnOutline === turnOutline &&
      previous.anchors === base.anchors
    ) {
      return previous;
    }
    return {
      conversationKey,
      latestPromptEvent,
      turnOutline,
      anchors: base.anchors,
    };
  }

  if (
    previous?.conversationKey === conversationKey &&
    previous.turnOutline === turnOutline &&
    previous.latestPromptEvent === latestPromptEvent
  ) {
    return previous;
  }

  // Append only newly sent live prompts beyond the persisted outline.
  let tailStart = feedItems.length;
  for (let i = feedItems.length - 1; i >= 0; i -= 1) {
    const item = feedItems[i];
    if (item.type === 'message' && item.event.author === 'user' && base.ids.has(item.key)) {
      tailStart = i + 1;
      break;
    }
    if (item.type === 'turn_skeleton') {
      tailStart = i + 1;
      break;
    }
  }
  const extraAnchors = promptAnchorsFromItems(feedItems.slice(tailStart)).filter(
    (anchor) => !base.ids.has(anchor.id),
  );
  return {
    conversationKey,
    latestPromptEvent,
    turnOutline,
    anchors: extraAnchors.length > 0 ? [...base.anchors, ...extraAnchors] : base.anchors,
  };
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
  const resolvedOffsetInRange = (
    start: number,
    end: number,
    center: number,
  ): { index: number; offset: number } | null => {
    const maxStep = Math.max(center - start, end - 1 - center);
    for (let step = 0; step <= maxStep; step += 1) {
      const right = center + step;
      if (right < end) {
        const offset = rowContentOffset(anchors[right].id);
        if (offset !== undefined) return { index: right, offset };
      }
      if (step > 0) {
        const left = center - step;
        if (left >= start) {
          const offset = rowContentOffset(anchors[left].id);
          if (offset !== undefined) return { index: left, offset };
        }
      }
    }
    return null;
  };

  let low = 0;
  let high = anchors.length;
  let firstAtOrAfter: { index: number; offset: number } | null = null;
  let lastBefore: { index: number; offset: number } | null = null;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const resolved = resolvedOffsetInRange(low, high, middle);
    if (!resolved) break;
    if (resolved.offset < bandStart) {
      lastBefore = resolved;
      low = resolved.index + 1;
    } else {
      firstAtOrAfter = resolved;
      high = resolved.index;
    }
  }

  if (firstAtOrAfter && firstAtOrAfter.offset <= bandEnd) {
    return anchors[firstAtOrAfter.index].id;
  }
  if (lastBefore) return anchors[lastBefore.index].id;
  if (firstAtOrAfter) return anchors[firstAtOrAfter.index].id;
  return null;
}

export function projectTimelineAnchors(
  previous: TimelineAnchorProjection | undefined,
  {
    conversationKey,
    feedItems,
    projectionMode,
    turnOutline,
  }: {
    conversationKey: string | null;
    feedItems: FeedItem[];
    projectionMode: 'full' | 'incremental' | 'prepend';
    turnOutline?: readonly TranscriptTurnOutline[];
  },
): TimelineAnchorProjection {
  if (turnOutline && turnOutline.length > 0) {
    return projectOutlinedTimelineAnchors(previous, conversationKey, turnOutline, feedItems);
  }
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
  turnOutline,
}: {
  feedItems: FeedItem[];
  projectionMode: 'full' | 'incremental' | 'prepend';
  isViewingChildSession: boolean;
  conversationKey: string | null;
  turnOutline?: readonly TranscriptTurnOutline[];
}): {
  timelineAnchors: ReturnType<typeof promptAnchorsFromItems>;
} {
  // When a full-session turn outline is available, anchor the rail from that
  // outline immediately on open so it never reshapes as slices hydrate.
  const anchorProjectionRef = useRef<TimelineAnchorProjection | undefined>(undefined);
  const anchorProjection = useMemo(() => {
    if (isViewingChildSession) return undefined;
    return projectTimelineAnchors(anchorProjectionRef.current, {
      conversationKey,
      feedItems,
      projectionMode,
      ...(turnOutline !== undefined ? { turnOutline } : {}),
    });
  }, [conversationKey, feedItems, isViewingChildSession, projectionMode, turnOutline]);
  useEffect(() => {
    anchorProjectionRef.current = anchorProjection;
  }, [anchorProjection]);
  return {
    timelineAnchors: anchorProjection?.anchors ?? NO_TIMELINE_ANCHORS,
  };
}
