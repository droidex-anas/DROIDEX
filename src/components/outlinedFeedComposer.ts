import type {
  TranscriptEvent,
  TranscriptTurnOutline,
  TranscriptTurnRange,
} from '@droidex/protocol';
import type { TranscriptMutation } from '../lib/transcriptMutation';
import { transcriptEventIsVisible } from '../lib/childSessions';
import type { SessionTurnHistory } from '../lib/transcriptTurnOutline';
import type { FeedItem } from './chatFeed';
import { buildGroupedFeed, type GroupedFeedOptions } from './chatFeedTurns';
import { foldApprovalRuns } from '../features/projects/approvalFold';

export interface OutlinedFeedInput {
  conversationKey: string;
  turnHistory: SessionTurnHistory | undefined;
  visibleTranscript: TranscriptEvent[];
  tailFeedItems: FeedItem[];
  tailUpdateKind: 'full' | 'append' | 'prepend';
  tailRebuiltFromIndex: number;
  options: GroupedFeedOptions;
}

export interface OutlinedFeedResult {
  items: FeedItem[];
  updateKind: 'full' | 'append' | 'prepend';
  rebuiltFromIndex: number;
}

export interface OutlinedTailSplit {
  tailTranscript: TranscriptEvent[];
  tailMutation: TranscriptMutation | undefined;
  tailRange: TranscriptTurnRange | null;
}

// Binary search for the first event whose `seq >= minSeq` (or `seq === undefined`,
// which only appears on live/unsynced events appended after persisted history).
function lowerBoundBySeq(events: readonly TranscriptEvent[], minSeq: number): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const mid = low + ((high - low) >> 1);
    const seq = events[mid].seq;
    if (seq !== undefined && seq < minSeq) low = mid + 1;
    else high = mid;
  }
  return low;
}

function upperBoundBySeq(events: readonly TranscriptEvent[], maxSeq: number): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const mid = low + ((high - low) >> 1);
    const seq = events[mid].seq;
    if (seq !== undefined && seq <= maxSeq) low = mid + 1;
    else high = mid;
  }
  return low;
}

// Isolate only the final persisted turn (plus any newly appended live events)
// for the incremental ChatFeedProjector. Keeping this boundary fixed at the
// last outline turn guarantees earlier slice hydrations never trigger a tail
// rebuild or shift tail item identities, even when a slice becomes contiguous
// with the tail.
export function createOutlinedTailSplitter(): (
  allTranscript: TranscriptEvent[],
  transcriptMutation: TranscriptMutation | undefined,
  turnHistory: SessionTurnHistory | undefined,
) => OutlinedTailSplit {
  let cachedTail: TranscriptEvent[] = [];
  let cachedFirst: TranscriptEvent | undefined;
  let cachedLast: TranscriptEvent | undefined;
  let cachedLength = 0;
  let cachedTailStartIndex = 0;
  let cachedRevision = 0;

  return function split(
    allTranscript: TranscriptEvent[],
    transcriptMutation: TranscriptMutation | undefined,
    turnHistory: SessionTurnHistory | undefined,
  ): OutlinedTailSplit {
    if (!turnHistory || turnHistory.outline.length === 0 || turnHistory.loadedRanges.length === 0) {
      cachedTail = allTranscript;
      cachedFirst = allTranscript[0];
      cachedLast = allTranscript.at(-1);
      cachedLength = allTranscript.length;
      cachedTailStartIndex = 0;
      cachedRevision = transcriptMutation?.revision ?? 0;
      return { tailTranscript: allTranscript, tailMutation: transcriptMutation, tailRange: null };
    }

    const lastOutlineIndex = turnHistory.outline.length - 1;
    const lastRange = turnHistory.loadedRanges.at(-1);
    if (!lastRange || lastRange.end < lastOutlineIndex) {
      cachedTail = [];
      cachedFirst = undefined;
      cachedLast = undefined;
      cachedLength = 0;
      cachedTailStartIndex = allTranscript.length;
      return { tailTranscript: [], tailMutation: undefined, tailRange: null };
    }

    const tailTurnRange: TranscriptTurnRange = { start: lastOutlineIndex, end: lastOutlineIndex };
    if (lastOutlineIndex === 0) {
      cachedTail = allTranscript;
      cachedFirst = allTranscript[0];
      cachedLast = allTranscript.at(-1);
      cachedLength = allTranscript.length;
      cachedTailStartIndex = 0;
      cachedRevision = transcriptMutation?.revision ?? 0;
      return {
        tailTranscript: allTranscript,
        tailMutation: transcriptMutation,
        tailRange: tailTurnRange,
      };
    }

    const tailStartSeq = turnHistory.outline[lastOutlineIndex].startSeq;
    const firstEvent = allTranscript.at(0);
    if (firstEvent && (firstEvent.seq === undefined || firstEvent.seq >= tailStartSeq)) {
      cachedTail = allTranscript;
      cachedFirst = allTranscript[0];
      cachedLast = allTranscript.at(-1);
      cachedLength = allTranscript.length;
      cachedTailStartIndex = 0;
      cachedRevision = transcriptMutation?.revision ?? 0;
      return {
        tailTranscript: allTranscript,
        tailMutation: transcriptMutation,
        tailRange: tailTurnRange,
      };
    }

    // O(1) fast path during live streaming when cachedTailStartIndex is still exact.
    let tailStartIndex: number;
    const cachedCandidate = allTranscript.at(cachedTailStartIndex);
    const beforeCandidate =
      cachedTailStartIndex > 0 ? allTranscript.at(cachedTailStartIndex - 1) : undefined;
    if (
      cachedCandidate &&
      (cachedCandidate.seq === undefined || cachedCandidate.seq >= tailStartSeq) &&
      (!beforeCandidate ||
        (beforeCandidate.seq !== undefined && beforeCandidate.seq < tailStartSeq))
    ) {
      tailStartIndex = cachedTailStartIndex;
    } else {
      tailStartIndex = lowerBoundBySeq(allTranscript, tailStartSeq);
    }

    const nextLength = allTranscript.length - tailStartIndex;
    const nextFirst = allTranscript[tailStartIndex];
    const nextLast = allTranscript.at(-1);

    // If an earlier historical slice hydrated before the tail, the tail suffix
    // is unchanged: return the exact previous array & revision so the tail
    // projector hits its O(1) cache instead of rebuilding.
    if (
      nextLength === cachedLength &&
      nextFirst === cachedFirst &&
      nextLast === cachedLast &&
      cachedLength > 0
    ) {
      cachedTailStartIndex = tailStartIndex;
      return {
        tailTranscript: cachedTail,
        tailMutation: {
          kind: 'reset',
          revision: cachedRevision,
          baseRevision: cachedRevision,
          previousLength: cachedLength,
          firstChangedIndex: 0,
        },
        tailRange: tailTurnRange,
      };
    }

    const tailTranscript = allTranscript.slice(tailStartIndex);
    let tailMutation: TranscriptMutation | undefined;
    if (
      transcriptMutation?.kind === 'append' &&
      tailStartIndex === cachedTailStartIndex &&
      transcriptMutation.firstChangedIndex >= tailStartIndex &&
      transcriptMutation.previousLength >= tailStartIndex
    ) {
      const nextRevision = cachedRevision + 1;
      tailMutation = {
        kind: 'append',
        revision: nextRevision,
        baseRevision: cachedRevision,
        previousLength: transcriptMutation.previousLength - tailStartIndex,
        firstChangedIndex: transcriptMutation.firstChangedIndex - tailStartIndex,
      };
      cachedRevision = nextRevision;
    } else {
      cachedRevision = transcriptMutation?.revision ?? cachedRevision + 1;
      tailMutation = {
        kind: 'reset',
        revision: cachedRevision,
        baseRevision: 0,
        previousLength: cachedLength,
        firstChangedIndex: 0,
      };
    }

    cachedTail = tailTranscript;
    cachedFirst = nextFirst;
    cachedLast = nextLast;
    cachedLength = nextLength;
    cachedTailStartIndex = tailStartIndex;

    return {
      tailTranscript,
      tailMutation,
      tailRange: tailTurnRange,
    };
  };
}

interface CachedTurnProjection {
  firstEvent: TranscriptEvent | undefined;
  lastEvent: TranscriptEvent | undefined;
  eventCount: number;
  optionsKey: string;
  items: FeedItem[];
}

function sliceOptionsKey(options: GroupedFeedOptions): string {
  return `${options.specContent ?? ''}\u0000${String(Boolean(options.changes))}\u0000${String(
    Boolean(options.childSessionCards),
  )}\u0000${String(Boolean(options.groupChildSessions))}\u0000${String(
    Boolean(options.foldLiveTurn),
  )}`;
}

// Compose the full-session virtualized feed from:
//   - memoized `turn_skeleton` rows for unloaded turn gaps (distinct keys from
//     hydrated prompt bubbles so TanStack Virtual never reuses a full-turn
//     skeleton measurement for a single hydrated prompt row)
//   - per-turn memoized grouped FeedItem[] projections for hydrated historical turns
//   - the live incrementally-projected tail FeedItem[]
export function createOutlinedFeedComposer(): (input: OutlinedFeedInput) => OutlinedFeedResult {
  let cachedConversationKey = '';
  let cachedOutline: TranscriptTurnOutline[] | undefined;
  const skeletonByOutline = new WeakMap<
    TranscriptTurnOutline,
    Extract<FeedItem, { type: 'turn_skeleton' }>
  >();
  const turnCache = new Map<number, CachedTurnProjection>();
  let cachedPrefix: FeedItem[] = [];
  let cachedPrefixHydrationVersion = -1;
  let cachedPrefixOptsKey = '';
  let cachedPrefixEndTurn = -1;
  let previousPrefixCount = -1;
  let previousHydrationVersion = -1;
  let previousPrefixKey = '';

  function resetCaches(
    conversationKey: string,
    outline: TranscriptTurnOutline[] | undefined,
  ): void {
    cachedConversationKey = conversationKey;
    cachedOutline = outline;
    turnCache.clear();
    cachedPrefix = [];
    cachedPrefixHydrationVersion = -1;
    cachedPrefixOptsKey = '';
    cachedPrefixEndTurn = -1;
    previousPrefixCount = -1;
    previousHydrationVersion = -1;
    previousPrefixKey = '';
  }

  function skeletonFor(entry: TranscriptTurnOutline): Extract<FeedItem, { type: 'turn_skeleton' }> {
    let item = skeletonByOutline.get(entry);
    if (!item) {
      item = {
        type: 'turn_skeleton',
        key: `turn-skeleton:${entry.promptEventId}`,
        outline: entry,
      };
      skeletonByOutline.set(entry, item);
    }
    return item;
  }

  function projectSingleTurn(
    visibleTranscript: readonly TranscriptEvent[],
    outline: readonly TranscriptTurnOutline[],
    turnIndex: number,
    options: GroupedFeedOptions,
    optsKey: string,
  ): FeedItem[] | null {
    const entry = outline[turnIndex];
    const startIdx = turnIndex === 0 ? 0 : lowerBoundBySeq(visibleTranscript, entry.startSeq);
    const endIdx = upperBoundBySeq(visibleTranscript, entry.endSeq);
    if (endIdx <= startIdx) return null;

    const firstEvent = visibleTranscript[startIdx];
    const lastEvent = visibleTranscript[endIdx - 1];
    const rawCount = endIdx - startIdx;
    const cached = turnCache.get(turnIndex);
    if (
      cached?.eventCount === rawCount &&
      cached.firstEvent === firstEvent &&
      cached.lastEvent === lastEvent &&
      cached.optionsKey === optsKey
    ) {
      return cached.items;
    }

    const turnEvents: TranscriptEvent[] = [];
    for (let i = startIdx; i < endIdx; i += 1) {
      const ev = visibleTranscript[i];
      if (ev.seq !== undefined && transcriptEventIsVisible(ev, null)) {
        turnEvents.push(ev);
      }
    }
    if (turnEvents.length === 0) return null;

    const projectedItems = foldApprovalRuns(buildGroupedFeed(turnEvents, false, options), 0).items;
    turnCache.set(turnIndex, {
      firstEvent,
      lastEvent,
      eventCount: rawCount,
      optionsKey: optsKey,
      items: projectedItems,
    });
    return projectedItems;
  }

  return function compose(input: OutlinedFeedInput): OutlinedFeedResult {
    const {
      conversationKey,
      turnHistory,
      visibleTranscript,
      tailFeedItems,
      tailUpdateKind,
      tailRebuiltFromIndex,
      options,
    } = input;

    if (!turnHistory || turnHistory.outline.length === 0) {
      if (cachedConversationKey !== conversationKey || cachedOutline !== undefined) {
        resetCaches(conversationKey, undefined);
      }
      return {
        items: tailFeedItems,
        updateKind: tailUpdateKind,
        rebuiltFromIndex: tailRebuiltFromIndex,
      };
    }

    if (cachedConversationKey !== conversationKey || cachedOutline !== turnHistory.outline) {
      resetCaches(conversationKey, turnHistory.outline);
    }

    const { outline, loadedRanges, hydrationVersion } = turnHistory;
    const lastOutlineIdx = outline.length - 1;
    const tailRange = loadedRanges.at(-1);
    const hasTailTurn = tailRange !== undefined && tailRange.end >= lastOutlineIdx;
    const prefixEndTurn = hasTailTurn ? lastOutlineIdx - 1 : lastOutlineIdx;

    if (prefixEndTurn < 0) {
      previousPrefixCount = 0;
      previousHydrationVersion = hydrationVersion;
      previousPrefixKey = '';
      return {
        items: tailFeedItems,
        updateKind: tailUpdateKind,
        rebuiltFromIndex: tailRebuiltFromIndex,
      };
    }

    const optsKey = sliceOptionsKey(options);
    let prefix: FeedItem[];
    if (
      cachedPrefixHydrationVersion === hydrationVersion &&
      cachedPrefixOptsKey === optsKey &&
      cachedPrefixEndTurn === prefixEndTurn
    ) {
      prefix = cachedPrefix;
    } else {
      prefix = [];
      let cursorTurn = 0;
      for (const range of loadedRanges) {
        if (range.start > prefixEndTurn) break;
        const clampedStart = Math.max(cursorTurn, range.start);
        const clampedEnd = Math.min(prefixEndTurn, range.end);
        for (let t = cursorTurn; t < clampedStart; t += 1) {
          prefix.push(skeletonFor(outline[t]));
        }
        for (let t = clampedStart; t <= clampedEnd; t += 1) {
          const turnItems = projectSingleTurn(visibleTranscript, outline, t, options, optsKey);
          if (turnItems && turnItems.length > 0) {
            for (const item of turnItems) prefix.push(item);
          } else {
            prefix.push(skeletonFor(outline[t]));
          }
        }
        cursorTurn = clampedEnd + 1;
      }
      for (let t = cursorTurn; t <= prefixEndTurn; t += 1) {
        prefix.push(skeletonFor(outline[t]));
      }
      cachedPrefix = prefix;
      cachedPrefixHydrationVersion = hydrationVersion;
      cachedPrefixOptsKey = optsKey;
      cachedPrefixEndTurn = prefixEndTurn;
    }

    const prefixCount = prefix.length;
    const prefixKey = `${String(hydrationVersion)}:${optsKey}:${String(prefixCount)}`;
    const items = tailFeedItems.length > 0 ? [...prefix, ...tailFeedItems] : prefix;
    const pureTailAppend =
      tailUpdateKind === 'append' &&
      previousHydrationVersion === hydrationVersion &&
      previousPrefixCount === prefixCount &&
      previousPrefixKey === prefixKey;

    previousPrefixCount = prefixCount;
    previousHydrationVersion = hydrationVersion;
    previousPrefixKey = prefixKey;

    return {
      items,
      updateKind: pureTailAppend ? 'append' : 'full',
      rebuiltFromIndex: pureTailAppend ? prefixCount + tailRebuiltFromIndex : 0,
    };
  };
}
