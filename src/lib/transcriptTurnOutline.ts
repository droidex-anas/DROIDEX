import type {
  TranscriptEvent,
  TranscriptTurnOutline,
  TranscriptTurnRange,
} from '@droidex/protocol';

export interface SessionTurnHistory {
  outline: TranscriptTurnOutline[];
  loadedRanges: TranscriptTurnRange[];
  hydrationVersion: number;
  lastFailedSlice?: {
    turnRange: TranscriptTurnRange;
    seq: number;
  };
  staleOutlineSeq?: number;
}

export function sameTurnRanges(
  left: readonly TranscriptTurnRange[],
  right: readonly TranscriptTurnRange[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i].start !== right[i].start || left[i].end !== right[i].end) return false;
  }
  return true;
}

export function mergeTurnRanges(
  existing: readonly TranscriptTurnRange[],
  incoming: TranscriptTurnRange,
): TranscriptTurnRange[] {
  const start = Math.min(incoming.start, incoming.end);
  const end = Math.max(incoming.start, incoming.end);
  const sorted = [...existing, { start, end }].sort((a, b) => a.start - b.start);
  const merged: TranscriptTurnRange[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range.start <= last.end + 1) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return merged;
}

export function isTurnLoaded(
  loadedRanges: readonly TranscriptTurnRange[],
  turnIndex: number,
): boolean {
  let low = 0;
  let high = loadedRanges.length - 1;
  while (low <= high) {
    const mid = low + ((high - low) >> 1);
    const range = loadedRanges[mid];
    if (turnIndex < range.start) high = mid - 1;
    else if (turnIndex > range.end) low = mid + 1;
    else return true;
  }
  return false;
}

export function isFullOutlineLoaded(
  outlineLength: number,
  loadedRanges: readonly TranscriptTurnRange[],
): boolean {
  return (
    outlineLength > 0 &&
    loadedRanges.length === 1 &&
    loadedRanges[0].start === 0 &&
    loadedRanges[0].end >= outlineLength - 1
  );
}

// Determine which outline turns are hydrated in `events` by matching each
// turn's canonical prompt event id within its outline sequence band.
export function loadedTurnRangesFromTranscript(
  outline: readonly TranscriptTurnOutline[],
  events: readonly TranscriptEvent[],
): TranscriptTurnRange[] {
  if (outline.length === 0 || events.length === 0) return [];
  const promptSeqById = new Map<string, number>();
  for (const event of events) {
    if (event.author === 'user' && event.seq !== undefined) {
      promptSeqById.set(event.id, event.seq);
    }
  }
  const ranges: TranscriptTurnRange[] = [];
  let rangeStart = -1;
  for (let i = 0; i < outline.length; i += 1) {
    const turn = outline[i];
    const promptSeq = promptSeqById.get(turn.promptEventId);
    const loaded =
      promptSeq !== undefined && promptSeq >= turn.startSeq && promptSeq <= turn.endSeq;
    if (loaded && rangeStart === -1) {
      rangeStart = i;
    } else if (!loaded && rangeStart !== -1) {
      ranges.push({ start: rangeStart, end: i - 1 });
      rangeStart = -1;
    }
  }
  if (rangeStart !== -1) ranges.push({ start: rangeStart, end: outline.length - 1 });
  return ranges;
}

// Choose a bounded contiguous unloaded slice around `target` (expanded by
// padBefore/padAfter) while avoiding already-loaded and already-in-flight turns.
export function nextUnloadedTurnSlice(options: {
  outlineLength: number;
  loadedRanges: readonly TranscriptTurnRange[];
  inFlightRanges: readonly TranscriptTurnRange[];
  target: TranscriptTurnRange;
  padBefore?: number;
  padAfter?: number;
  maxTurns?: number;
}): TranscriptTurnRange | null {
  const {
    outlineLength,
    loadedRanges,
    inFlightRanges,
    target,
    padBefore = 4,
    padAfter = 6,
    maxTurns = 14,
  } = options;
  if (outlineLength <= 0) return null;

  const isCovered = (turnIndex: number) =>
    isTurnLoaded(loadedRanges, turnIndex) ||
    inFlightRanges.some((range) => turnIndex >= range.start && turnIndex <= range.end);

  const clampedStart = Math.max(0, Math.min(outlineLength - 1, Math.floor(target.start)));
  const clampedEnd = Math.max(clampedStart, Math.min(outlineLength - 1, Math.floor(target.end)));

  // Find the first contiguous unloaded run inside the visible/target band so
  // a slice never spans across already-loaded or in-flight turns.
  let firstNeeded = -1;
  let end = -1;
  for (let i = clampedStart; i <= clampedEnd; i += 1) {
    if (!isCovered(i)) {
      if (firstNeeded === -1) firstNeeded = i;
      end = i;
      if (end - firstNeeded + 1 >= maxTurns) break;
    } else if (firstNeeded !== -1) {
      break;
    }
  }
  if (firstNeeded === -1) return null;

  // Expand cleanly within unloaded territory up to maxTurns so we neither
  // re-fetch hydrated neighbors nor read unnecessarily huge ranges.
  let start = firstNeeded;

  let beforeRemaining = padBefore;
  while (start > 0 && beforeRemaining > 0 && end - start + 1 < maxTurns && !isCovered(start - 1)) {
    start -= 1;
    beforeRemaining -= 1;
  }

  let afterRemaining = padAfter;
  while (
    end < outlineLength - 1 &&
    afterRemaining > 0 &&
    end - start + 1 < maxTurns &&
    !isCovered(end + 1)
  ) {
    end += 1;
    afterRemaining -= 1;
  }

  return { start, end };
}
