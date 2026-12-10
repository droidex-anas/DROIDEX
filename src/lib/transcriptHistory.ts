import type { TranscriptEvent } from '@droidex/protocol';
import { composePrompt } from './composePrompt';
import { promptWithSideChatReplies } from './sideChats';
import { hasCompleteAppBlock, hasIncompleteAppBlock } from './appBlocks';
import {
  REPLAY_DEDUP_TOLERANCE_MS,
  TRUNCATED_TEXT_TAIL,
  closestFullTextForReplay,
  indexReplayCandidates,
  isFullTextForTruncatedReplay,
  isUnpersistedTextPrefix,
  nearbyReplayCandidates,
  replayScope,
  replayTextKey,
  replayTimeDifferenceMs,
  sessionKey,
} from './transcriptReplayIndex';
import type { ReplayCandidateTree } from './transcriptReplayIndex';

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

export function textMessageKey(event: TranscriptEvent): string | undefined {
  if (!event.textUpdate || event.author || (event.kind !== 'text' && event.kind !== 'thinking')) {
    return undefined;
  }
  return `${sessionKey(event)}:${event.kind}:${event.textUpdate.messageId}`;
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

// Merge a random-access historical slice into the existing transcript in
// canonical `seq` order while keeping unsequenced events (seq === undefined)
// anchored beside their surrounding sequenced events rather than shifting
// interior live rows to the tail.
export function reconcileTranscriptSlice(
  existing: TranscriptEvent[],
  sliceEvents: TranscriptEvent[],
): TranscriptEvent[] {
  if (sliceEvents.length === 0) return existing;
  const incomingById = new Map<string, TranscriptEvent>();
  const incomingByMessage = new Map<string, TranscriptEvent>();
  for (const event of sliceEvents) {
    incomingById.set(event.id, event);
    const key = textMessageKey(event);
    if (key) incomingByMessage.set(key, event);
  }
  const consumed = new Set<TranscriptEvent>();
  const updatedExisting: TranscriptEvent[] = [];
  let replacedExisting = false;
  for (const event of existing) {
    const key = textMessageKey(event);
    const match = incomingById.get(event.id) ?? (key ? incomingByMessage.get(key) : undefined);
    if (!match) {
      updatedExisting.push(event);
      continue;
    }
    if (consumed.has(match)) {
      replacedExisting = true;
      continue;
    }
    consumed.add(match);
    if (match.seq !== event.seq || match.id !== event.id) {
      const keepLongerText =
        typeof event.text === 'string' &&
        typeof match.text === 'string' &&
        event.text.length > match.text.length &&
        event.text.startsWith(match.text);
      updatedExisting.push(keepLongerText ? { ...match, text: event.text } : match);
      replacedExisting = true;
    } else {
      updatedExisting.push(event);
    }
  }
  const incoming = sliceEvents.filter((event) => !consumed.has(event));
  if (!replacedExisting && incoming.length === 0) return existing;

  const sequenced: TranscriptEvent[] = [];
  const beforeAnchor = new Map<TranscriptEvent, TranscriptEvent[]>();
  const afterAnchor = new Map<TranscriptEvent, TranscriptEvent[]>();
  const trailing: TranscriptEvent[] = [];

  const attachSource = (source: readonly TranscriptEvent[]) => {
    let firstSeqIdx = -1;
    let lastSeqIdx = -1;
    for (let i = 0; i < source.length; i += 1) {
      if (source[i].seq !== undefined) {
        if (firstSeqIdx === -1) firstSeqIdx = i;
        lastSeqIdx = i;
      }
    }
    if (firstSeqIdx === -1) {
      trailing.push(...source);
      return;
    }
    if (firstSeqIdx > 0) {
      const anchor = source[firstSeqIdx];
      const bucket = beforeAnchor.get(anchor) ?? [];
      for (let i = 0; i < firstSeqIdx; i += 1) bucket.push(source[i]);
      beforeAnchor.set(anchor, bucket);
    }
    let lastAnchor: TranscriptEvent | null = null;
    for (let i = firstSeqIdx; i <= lastSeqIdx; i += 1) {
      const event = source[i];
      if (event.seq !== undefined) {
        sequenced.push(event);
        lastAnchor = event;
      } else if (lastAnchor) {
        const bucket = afterAnchor.get(lastAnchor) ?? [];
        bucket.push(event);
        afterAnchor.set(lastAnchor, bucket);
      }
    }
    for (let i = lastSeqIdx + 1; i < source.length; i += 1) {
      trailing.push(source[i]);
    }
  };

  attachSource(updatedExisting);
  attachSource(incoming);
  sequenced.sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0));

  if (beforeAnchor.size === 0 && afterAnchor.size === 0) {
    return trailing.length > 0 ? [...sequenced, ...trailing] : sequenced;
  }
  const merged: TranscriptEvent[] = [];
  for (const event of sequenced) {
    const before = beforeAnchor.get(event);
    if (before) merged.push(...before);
    merged.push(event);
    const after = afterAnchor.get(event);
    if (after) merged.push(...after);
  }
  if (trailing.length > 0) merged.push(...trailing);
  return merged;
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
