import type { TranscriptEvent } from '@droidex/protocol';

// Replay-candidate indexing for transcript reconciliation: same-content events
// arrive within moments of their live twin, so candidates are indexed by key
// into interval trees that answer "what live event sits near this replay"
// without scanning the transcript. Pure indexing machinery; the reconciliation
// policy lives in transcriptHistory.ts.

// A persisted twin is emitted within moments of its live event. Same-content
// events further apart are independent occurrences and must both survive.
export const REPLAY_DEDUP_TOLERANCE_MS = 5_000;
export const TRUNCATED_TEXT_TAIL = /\n\n\[truncated (\d+) chars\]$/;

export function sessionKey(event: TranscriptEvent): string {
  return event.role === 'primary' && event.sourceSessionId !== 'user'
    ? 'primary'
    : event.sourceSessionId;
}

export function replayScope(event: TranscriptEvent): string {
  return `${sessionKey(event)}:${event.author ?? event.role}:${event.kind}`;
}

export function replayTimeDifferenceMs(left: TranscriptEvent, right: TranscriptEvent): number {
  const leftStart = Math.min(left.ts, left.endTs ?? left.ts);
  const leftEnd = Math.max(left.ts, left.endTs ?? left.ts);
  const rightStart = Math.min(right.ts, right.endTs ?? right.ts);
  const rightEnd = Math.max(right.ts, right.endTs ?? right.ts);
  if (leftEnd < rightStart) return rightStart - leftEnd;
  if (rightEnd < leftStart) return leftStart - rightEnd;
  return 0;
}

export interface ReplayCandidate {
  event: TranscriptEvent;
  order: number;
  start: number;
  end: number;
}

export interface ReplayCandidateTree {
  candidate: ReplayCandidate;
  maxEnd: number;
  left?: ReplayCandidateTree;
  right?: ReplayCandidateTree;
}

export function indexReplayCandidates(
  events: TranscriptEvent[],
  candidateKey: (event: TranscriptEvent) => string | undefined,
): Map<string, ReplayCandidateTree> {
  const buckets = new Map<string, ReplayCandidate[]>();
  events.forEach((event, order) => {
    const bucketKey = candidateKey(event);
    if (bucketKey === undefined) return;
    const candidates = buckets.get(bucketKey) ?? [];
    candidates.push({
      event,
      order,
      start: Math.min(event.ts, event.endTs ?? event.ts),
      end: Math.max(event.ts, event.endTs ?? event.ts),
    });
    buckets.set(bucketKey, candidates);
  });
  const build = (
    candidates: ReplayCandidate[],
    from: number,
    to: number,
  ): ReplayCandidateTree | undefined => {
    if (from >= to) return undefined;
    const middle = (from + to) >>> 1;
    const candidate = candidates[middle];
    const left = build(candidates, from, middle);
    const right = build(candidates, middle + 1, to);
    return {
      candidate,
      left,
      right,
      maxEnd: Math.max(candidate.end, left?.maxEnd ?? -Infinity, right?.maxEnd ?? -Infinity),
    };
  };
  const index = new Map<string, ReplayCandidateTree>();
  for (const [bucketKey, candidates] of buckets) {
    candidates.sort((left, right) => left.start - right.start);
    const tree = build(candidates, 0, candidates.length);
    if (tree) index.set(bucketKey, tree);
  }
  return index;
}

export function nearbyReplayCandidates(
  index: Map<string, ReplayCandidateTree>,
  event: TranscriptEvent,
  key: string,
  limit = Infinity,
): ReplayCandidate[] {
  const start = Math.min(event.ts, event.endTs ?? event.ts);
  const end = Math.max(event.ts, event.endTs ?? event.ts);
  const candidates: ReplayCandidate[] = [];
  const visit = (tree: ReplayCandidateTree | undefined) => {
    if (!tree || candidates.length >= limit || start - tree.maxEnd > REPLAY_DEDUP_TOLERANCE_MS)
      return;
    visit(tree.left);
    if (candidates.length >= limit || tree.candidate.start - end > REPLAY_DEDUP_TOLERANCE_MS)
      return;
    if (replayTimeDifferenceMs(tree.candidate.event, event) <= REPLAY_DEDUP_TOLERANCE_MS)
      candidates.push(tree.candidate);
    visit(tree.right);
  };
  visit(index.get(key));
  return candidates;
}

export function closestFullTextForReplay(
  index: Map<string, ReplayCandidateTree>,
  replayed: TranscriptEvent,
  matchedLiveIds: Set<string>,
): TranscriptEvent | undefined {
  const truncated = parseTruncatedReplay(replayed.text ?? '');
  if (!truncated) return undefined;
  let closest: ReplayCandidate | undefined;
  let closestDifferenceMs = Infinity;
  const key = `${replayScope(replayed)}:${String(truncated.fullLength)}`;
  for (const candidate of nearbyReplayCandidates(index, replayed, key)) {
    const live = candidate.event;
    if (matchedLiveIds.has(live.id) || !live.text?.startsWith(truncated.retainedPrefix)) continue;
    const differenceMs = replayTimeDifferenceMs(live, replayed);
    if (
      differenceMs < closestDifferenceMs ||
      (differenceMs === closestDifferenceMs && candidate.order < (closest?.order ?? Infinity))
    ) {
      closest = candidate;
      closestDifferenceMs = differenceMs;
    }
  }
  return closest?.event;
}

function parseTruncatedReplay(
  replayed: string,
): { retainedPrefix: string; fullLength: number } | undefined {
  const tail = TRUNCATED_TEXT_TAIL.exec(replayed);
  if (!tail) return undefined;
  const removedCount = Number(tail[1]);
  if (!Number.isSafeInteger(removedCount) || removedCount <= 0) return undefined;
  return {
    retainedPrefix: replayed.slice(0, tail.index),
    fullLength: tail.index + removedCount,
  };
}

export function isFullTextForTruncatedReplay(full: string, replayed: string): boolean {
  const truncated = parseTruncatedReplay(replayed);
  return full.length === truncated?.fullLength && full.startsWith(truncated.retainedPrefix);
}

export function isUnpersistedTextPrefix(
  candidate: TranscriptEvent,
  full: TranscriptEvent,
  persistedById: Map<string, ReplayCandidateTree>,
  persistedByText: Map<string, ReplayCandidateTree>,
): boolean {
  if (replayScope(candidate) !== replayScope(full)) return false;
  if (typeof candidate.text !== 'string' || typeof full.text !== 'string') return false;
  if (
    candidate.text.length === 0 ||
    candidate.text.length >= full.text.length ||
    !full.text.startsWith(candidate.text) ||
    replayTimeDifferenceMs(candidate, full) > REPLAY_DEDUP_TOLERANCE_MS
  ) {
    return false;
  }
  return (
    nearbyReplayCandidates(persistedById, candidate, candidate.id, 1).length === 0 &&
    nearbyReplayCandidates(persistedByText, candidate, replayTextKey(candidate), 1).length === 0
  );
}

export function replayTextKey(event: TranscriptEvent): string {
  return JSON.stringify([replayScope(event), event.text]);
}
