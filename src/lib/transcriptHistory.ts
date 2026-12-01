import type { TranscriptEvent } from '@droidex/protocol';
import { composePrompt } from './composePrompt';
import { promptWithSideChatReplies } from './sideChats';
import { hasCompleteAppBlock, hasIncompleteAppBlock } from './appBlocks';

// A persisted twin is emitted within moments of its live event. Same-content
// events further apart are independent occurrences and must both survive.
const REPLAY_DEDUP_TOLERANCE_MS = 5_000;
const TRUNCATED_TEXT_TAIL = /\n\n\[truncated (\d+) chars\]$/;
const PARTIAL_REPLAY_ANCHOR_CHARS = 64;

function isOptimisticEcho(event: TranscriptEvent): boolean {
  return event.id.startsWith('seed-') || event.id.startsWith('local-');
}

// Replay splits attached side-chat answers off the text, and a prompt can be
// only answers, so user prompts are compared with the answers put back.
function userPromptTexts(events: TranscriptEvent[]): Set<string> {
  const texts = new Set<string>();
  for (const event of events) {
    if (event.author !== 'user') continue;
    const text = promptWithSideChatReplies(event.text ?? '', event.sideChatReplies ?? []);
    if (text) texts.add(text);
  }
  return texts;
}

// An optimistic user echo stores raw input, while history persists the composed
// prompt (raw text plus skill/file context). Match either representation.
function echoMatchesPersisted(event: TranscriptEvent, persisted: Set<string>): boolean {
  const rawText = event.text ?? '';
  const files = event.files ?? [];
  // A prompt whose skills, plugins or apps reached the harness as structured
  // mentions persists with its words and files alone, so match that shape too.
  const shapes = [
    rawText,
    composePrompt(rawText, event.skills ?? [], files),
    composePrompt(rawText, [], files),
  ];
  return shapes.some((shape) => {
    const sent = promptWithSideChatReplies(shape, event.sideChatReplies ?? []);
    return sent !== '' && persisted.has(sent);
  });
}

function sessionKey(event: TranscriptEvent): string {
  return event.role === 'primary' && event.sourceSessionId !== 'user'
    ? 'primary'
    : event.sourceSessionId;
}

function replayScope(event: TranscriptEvent): string {
  return `${sessionKey(event)}:${event.author ?? event.role}:${event.kind}`;
}

export function textMessageKey(event: TranscriptEvent): string | undefined {
  if (!event.textUpdate || event.author || (event.kind !== 'text' && event.kind !== 'thinking')) {
    return undefined;
  }
  return `${sessionKey(event)}:${event.kind}:${event.textUpdate.messageId}`;
}

function replayTimeDifferenceMs(left: TranscriptEvent, right: TranscriptEvent): number {
  const leftStart = Math.min(left.ts, left.endTs ?? left.ts);
  const leftEnd = Math.max(left.ts, left.endTs ?? left.ts);
  const rightStart = Math.min(right.ts, right.endTs ?? right.ts);
  const rightEnd = Math.max(right.ts, right.endTs ?? right.ts);
  if (leftEnd < rightStart) return rightStart - leftEnd;
  if (rightEnd < leftStart) return leftStart - rightEnd;
  return 0;
}

interface ReplayCandidate {
  event: TranscriptEvent;
  order: number;
  start: number;
  end: number;
}

interface ReplayCandidateTree {
  candidate: ReplayCandidate;
  maxEnd: number;
  left?: ReplayCandidateTree;
  right?: ReplayCandidateTree;
}

function indexReplayCandidates(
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

function nearbyReplayCandidates(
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

function closestFullTextForReplay(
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

function isFullTextForTruncatedReplay(full: string, replayed: string): boolean {
  const truncated = parseTruncatedReplay(replayed);
  return full.length === truncated?.fullLength && full.startsWith(truncated.retainedPrefix);
}

function isUnpersistedTextPrefix(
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

function replayTextKey(event: TranscriptEvent): string {
  return JSON.stringify([replayScope(event), event.text]);
}

function replayedTextSupersedesLiveGap(live: TranscriptEvent, replayed: TranscriptEvent): boolean {
  if (replayScope(live) !== replayScope(replayed)) return false;
  if (typeof live.text !== 'string' || typeof replayed.text !== 'string') return false;
  if (
    live.text.length >= replayed.text.length ||
    replayTimeDifferenceMs(live, replayed) > REPLAY_DEDUP_TOLERANCE_MS
  ) {
    return false;
  }

  let prefixLength = 0;
  while (
    prefixLength < live.text.length &&
    live.text[prefixLength] === replayed.text[prefixLength]
  ) {
    prefixLength += 1;
  }
  const suffix = live.text.slice(prefixLength);
  return (
    prefixLength >= PARTIAL_REPLAY_ANCHOR_CHARS &&
    suffix.length >= PARTIAL_REPLAY_ANCHOR_CHARS &&
    replayed.text.endsWith(suffix)
  );
}

function supersededLiveGapIds(existing: TranscriptEvent[], page: TranscriptEvent[]): Set<string> {
  const ids = new Set<string>();
  const incomplete = existing.filter(
    (event) => typeof event.text === 'string' && hasIncompleteAppBlock(event.text),
  );
  if (incomplete.length === 0) return ids;
  const complete = page.filter(
    (event) =>
      typeof event.text === 'string' &&
      hasCompleteAppBlock(event.text) &&
      !hasIncompleteAppBlock(event.text),
  );
  for (const replayed of complete) {
    for (const live of incomplete) {
      if (replayedTextSupersedesLiveGap(live, replayed)) ids.add(live.id);
    }
  }
  return ids;
}

export function reconcilePrependedTranscript(
  existing: TranscriptEvent[],
  olderPage: TranscriptEvent[],
): TranscriptEvent[] {
  const olderUserText = userPromptTexts(olderPage);
  const olderLastTs = olderPage.at(-1)?.ts ?? 0;
  const supersededEcho = (event: TranscriptEvent) =>
    isOptimisticEcho(event) &&
    event.author === 'user' &&
    event.ts <= olderLastTs &&
    echoMatchesPersisted(event, olderUserText);
  const kept = existing.filter((event) => !supersededEcho(event));
  const retainedIds = new Set(kept.map((event) => event.id));
  const retainedMessages = new Set(kept.map(textMessageKey).filter((key) => key !== undefined));
  const older = olderPage.filter((event) => {
    const key = textMessageKey(event);
    return !retainedIds.has(event.id) && (!key || !retainedMessages.has(key));
  });
  return older.length > 0 || kept.length !== existing.length ? [...older, ...kept] : existing;
}

function truncatedReplayReplacements(
  unkeyedExisting: TranscriptEvent[],
  unkeyedPage: TranscriptEvent[],
  supersededLiveIds: Set<string>,
): Map<string, TranscriptEvent> {
  // Persisted history deliberately caps very large text blocks. When a live
  // event still carries that block in full, keep the lossless event and remove
  // its replay twin instead of rendering both versions as separate answers.
  const liveReplacementByPageId = new Map<string, TranscriptEvent>();
  const matchedLiveIds = new Set<string>();
  const truncatedPage = unkeyedPage.filter(
    (event) => typeof event.text === 'string' && TRUNCATED_TEXT_TAIL.test(event.text),
  );
  if (truncatedPage.length === 0) return liveReplacementByPageId;
  let replayCandidates: Map<string, ReplayCandidateTree> | undefined;
  let persistedById: Map<string, ReplayCandidateTree> | undefined;
  let persistedByText: Map<string, ReplayCandidateTree> | undefined;
  const fullTextCandidates = indexReplayCandidates(unkeyedExisting, (event) => {
    const text = event.text;
    return typeof text === 'string' ? `${replayScope(event)}:${String(text.length)}` : undefined;
  });
  for (const replayed of truncatedPage) {
    const closestLive = closestFullTextForReplay(fullTextCandidates, replayed, matchedLiveIds);
    if (!closestLive) continue;
    liveReplacementByPageId.set(replayed.id, closestLive);
    matchedLiveIds.add(closestLive.id);
    replayCandidates ??= indexReplayCandidates(unkeyedExisting, replayScope);
    persistedById ??= indexReplayCandidates(unkeyedPage, (event) => event.id);
    persistedByText ??= indexReplayCandidates(unkeyedPage, replayTextKey);
    for (const { event: candidate } of nearbyReplayCandidates(
      replayCandidates,
      closestLive,
      replayScope(closestLive),
    )) {
      if (
        !supersededLiveIds.has(candidate.id) &&
        candidate.id !== closestLive.id &&
        isUnpersistedTextPrefix(candidate, closestLive, persistedById, persistedByText)
      ) {
        supersededLiveIds.add(candidate.id);
      }
    }
  }
  return liveReplacementByPageId;
}

export function reconcileRestoredTranscript(
  existing: TranscriptEvent[],
  page: TranscriptEvent[],
  pageIsComplete: boolean,
): TranscriptEvent[] {
  const liveMessages = new Map<string, TranscriptEvent>();
  for (const event of existing) {
    const key = textMessageKey(event);
    if (key) liveMessages.set(key, event);
  }
  const unkeyedExisting = existing.filter((event) => !event.textUpdate);
  const unkeyedPage = page.filter((event) => !event.textUpdate);
  const supersededLiveIds = supersededLiveGapIds(unkeyedExisting, unkeyedPage);
  const liveReplacementByPageId = truncatedReplayReplacements(
    unkeyedExisting,
    unkeyedPage,
    supersededLiveIds,
  );
  const authoritativePage = page.map((event) => {
    const key = textMessageKey(event);
    const live = key ? liveMessages.get(key) : undefined;
    if (
      live?.text &&
      event.text &&
      ((live.text.length > event.text.length && live.text.startsWith(event.text)) ||
        isFullTextForTruncatedReplay(live.text, event.text))
    ) {
      return { ...event, text: live.text, endTs: live.endTs ?? live.ts };
    }
    return liveReplacementByPageId.get(event.id) ?? event;
  });
  const pageIds = new Set(authoritativePage.map((event) => event.id));
  const pageMessages = new Set(authoritativePage.map(textMessageKey));
  const pageUserText = userPromptTexts(authoritativePage);
  const firstTs = authoritativePage[0]?.ts ?? 0;
  const lastTs = authoritativePage.at(-1)?.ts ?? 0;
  const supersededEcho = (event: TranscriptEvent) =>
    isOptimisticEcho(event) &&
    event.author === 'user' &&
    event.ts <= lastTs &&
    (pageIsComplete || event.ts >= firstTs) &&
    echoMatchesPersisted(event, pageUserText);
  // Live primary events carry the provider identity while restored history
  // canonicalizes the source to "primary". Logical child identities already
  // match on both paths and therefore remain isolated from siblings.
  // Keep full text out of concatenated signature keys: copying a large answer
  // into a template string costs as much as retaining another copy of it. The
  // inner map still compares the exact text content without allocating a
  // concatenated signature.
  const contentScope = (event: TranscriptEvent) => {
    if (event.toolUseId) return `tool:${sessionKey(event)}:${event.kind}:${event.toolUseId}`;
    return `${sessionKey(event)}:${event.author ?? event.role}:${event.kind}`;
  };
  const contentText = (event: TranscriptEvent) => (event.toolUseId ? '' : (event.text ?? ''));
  const pageSignatures = new Map<string, Map<string, number[]>>();
  for (const event of authoritativePage) {
    if (event.textUpdate) continue;
    const scope = contentScope(event);
    const text = contentText(event);
    const scoped = pageSignatures.get(scope) ?? new Map<string, number[]>();
    if (!pageSignatures.has(scope)) pageSignatures.set(scope, scoped);
    const timestamps = scoped.get(text);
    if (timestamps) timestamps.push(event.ts);
    else scoped.set(text, [event.ts]);
  }
  const isReplayedDuplicate = (event: TranscriptEvent) => {
    // Echo reconciliation intentionally has stricter time-window semantics.
    if (isOptimisticEcho(event)) return false;
    const messageKey = textMessageKey(event);
    if (messageKey) return pageMessages.has(messageKey);
    const timestamps = pageSignatures.get(contentScope(event))?.get(contentText(event));
    if (!timestamps || timestamps.length === 0) return false;
    const startTs = Math.min(event.ts, event.endTs ?? event.ts);
    const endTs = Math.max(event.ts, event.endTs ?? event.ts);
    let closestIndex = -1;
    let closestDifferenceMs = Infinity;
    for (let index = 0; index < timestamps.length; index++) {
      const timestamp = timestamps[index];
      let differenceMs = 0;
      if (timestamp < startTs) differenceMs = startTs - timestamp;
      else if (timestamp > endTs) differenceMs = timestamp - endTs;
      if (differenceMs < closestDifferenceMs) {
        closestDifferenceMs = differenceMs;
        closestIndex = index;
      }
    }
    if (closestIndex < 0 || closestDifferenceMs > REPLAY_DEDUP_TOLERANCE_MS) return false;
    timestamps.splice(closestIndex, 1);
    return true;
  };
  const liveOnly = existing.filter(
    (event) =>
      !supersededLiveIds.has(event.id) &&
      !pageIds.has(event.id) &&
      !supersededEcho(event) &&
      !isReplayedDuplicate(event),
  );
  if (page.length === 0) return existing;
  liveOnly.sort((left, right) => left.ts - right.ts);
  const merged: TranscriptEvent[] = [];
  let liveIndex = 0;
  for (const event of authoritativePage) {
    while (liveIndex < liveOnly.length && liveOnly[liveIndex].ts < event.ts) {
      merged.push(liveOnly[liveIndex++]);
    }
    merged.push(event);
  }
  for (; liveIndex < liveOnly.length; liveIndex++) {
    merged.push(liveOnly[liveIndex]);
  }
  return merged;
}

function reconcileTranscriptPage(
  existing: TranscriptEvent[],
  page: TranscriptEvent[],
  mode: 'replace' | 'prepend',
  hasMore: boolean,
): TranscriptEvent[] {
  return mode === 'prepend'
    ? reconcilePrependedTranscript(existing, page)
    : reconcileRestoredTranscript(existing, page, !hasMore);
}

// A refresh carries only the latest page. One with older history behind it
// that shares nothing with the loaded events starts after them, leaving a gap.
export function isDisjointLatestPage(
  transcript: TranscriptEvent[],
  sourceSessionId: string,
  page: TranscriptEvent[],
  hasMore: boolean,
): boolean {
  if (!hasMore || page.length === 0) return false;
  const pageIds = new Set(page.map((event) => event.id));
  const pageMessages = new Set(page.map(textMessageKey));
  pageMessages.delete(undefined);
  return !transcript.some(
    (event) =>
      event.sourceSessionId === sourceSessionId &&
      (pageIds.has(event.id) || pageMessages.has(textMessageKey(event))),
  );
}

export function reconcileTranscriptSourcePage(
  transcript: TranscriptEvent[],
  sourceSessionId: string,
  page: TranscriptEvent[],
  mode: 'replace' | 'prepend',
  hasMore: boolean,
): { transcript: TranscriptEvent[]; sourceEvents: TranscriptEvent[] } {
  const existingSourceEvents = transcript.filter(
    (event) => event.sourceSessionId === sourceSessionId,
  );
  const sourceEvents = reconcileTranscriptPage(existingSourceEvents, page, mode, hasMore);
  if (sourceEvents === existingSourceEvents) return { transcript, sourceEvents };

  const merged: TranscriptEvent[] = [];
  let inserted = false;
  for (const event of transcript) {
    if (event.sourceSessionId !== sourceSessionId) {
      merged.push(event);
      continue;
    }
    if (!inserted) {
      merged.push(...sourceEvents);
      inserted = true;
    }
  }
  if (!inserted) merged.push(...sourceEvents);
  return { transcript: merged, sourceEvents };
}
