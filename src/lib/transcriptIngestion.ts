import type { TranscriptEvent } from '@droidex/protocol';
import { isPrimaryStreamingTextEvent, type TranscriptMutationChange } from './transcriptMutation';
import {
  asChunkedSequence,
  insertChunkedSequence,
  replaceChunkedSequenceAt,
  replaceChunkedSequenceSuffix,
} from './chunkedSequence';
import {
  appendTranscriptText,
  estimateAppendedTranscriptCost,
  estimateReplacedTranscriptEventCost,
} from './transcriptWindow';
import { isChildSessionTool, mergeChildSessionSpawn } from './childSessionEvents';
import { textMessageKey } from './transcriptHistory';

export interface TranscriptIngestionResult {
  events: TranscriptEvent[];
  estimatedCost: number;
  change: TranscriptMutationChange | null;
}

interface TranscriptRuntime {
  events: TranscriptEvent[];
  eventIds: EventIdIndex;
  indexes: TranscriptIndexes;
}

interface TranscriptIndexes {
  firstUserEvent: TranscriptEvent | undefined;
  firstUserIndex: number | undefined;
  latestActivityBySource: ReadonlyMap<string, TranscriptEvent>;
  childSpawns: ReadonlyMap<string, TranscriptEvent>;
  // sourceSessionId + toolUseId → position of the one stable event a streamed
  // call coalesces into, so interleaved snapshots of parallel calls merge
  // instead of duplicating. Provider ids are only unique within one session.
  toolCallIndexByUseId: ReadonlyMap<string, number>;
  textIndexByMessageId: ReadonlyMap<string, number>;
}

interface EventIdIndex {
  buckets: readonly (ReadonlySet<string> | undefined)[];
}

function copyOnFirstWrite<K, V>(index: ReadonlyMap<K, V>): () => Map<K, V> {
  let owned: Map<K, V> | undefined;
  return () => (owned ??= new Map(index));
}

function batchIndexMaps(indexes: TranscriptIndexes) {
  return {
    latestActivityBySource: copyOnFirstWrite(indexes.latestActivityBySource),
    childSpawns: copyOnFirstWrite(indexes.childSpawns),
    toolCallIndexByUseId: copyOnFirstWrite(indexes.toolCallIndexByUseId),
    textIndexByMessageId: copyOnFirstWrite(indexes.textIndexByMessageId),
  };
}

type WritableIndexMaps = ReturnType<typeof batchIndexMaps>;

const EVENT_ID_BUCKET_COUNT = 256;
const transcriptRuntimes = new WeakMap<readonly TranscriptEvent[], TranscriptRuntime>();

// Streaming delta IDs stay out of the retained index; coalescing does not keep
// those events (sidecar streamingDeltaCoalescer.ts mergeStreamingDelta semantics).
export function ingestTranscriptEvents(
  previous: TranscriptEvent[],
  previousCost: number,
  incoming: readonly TranscriptEvent[],
): TranscriptIngestionResult {
  const previousRuntime = transcriptRuntime(previous);
  let events = previousRuntime.events;
  let eventIds = previousRuntime.eventIds;
  let indexes = previousRuntime.indexes;
  const writableIndexes = batchIndexMaps(indexes);
  const appendEventId = batchEventIdIndex(eventIds);
  let estimatedCost = previousCost;
  let firstChangedIndex: number | undefined;
  let primaryTextChangedIndex: number | undefined;

  const recordChange = (index: number): void => {
    firstChangedIndex = Math.min(firstChangedIndex ?? index, index);
  };
  const recordPrimaryTextChange = (event: TranscriptEvent, index: number): void => {
    if (isPrimaryStreamingTextEvent(event)) primaryTextChangedIndex = index;
  };

  for (const event of incoming) {
    const textTarget = textMergeTarget(events, indexes, event);
    if (hasEventId(eventIds, event.id) && !(event.textUpdate?.kind === 'snapshot' && textTarget)) {
      // The sidecar can correct a finished utterance with more text under the
      // same id, including when both versions arrive from durable history.
      const grown = grownSpokenRow(events, event);
      if (!grown) continue;
      events = replaceChunkedSequenceAt(events, grown.index, grown.merged);
      indexes = replaceIndexedEvent(indexes, grown.existing, grown.merged, writableIndexes);
      recordChange(grown.index);
      estimatedCost = estimateReplacedTranscriptEventCost(
        estimatedCost,
        grown.existing,
        grown.merged,
      );
      continue;
    }
    // Unkeyed deltas mirror sidecar mergeStreamingDelta(). Native items keep
    // their message boundary even when other sources interrupt the stream.
    if (textTarget) {
      const merged =
        event.textUpdate?.kind === 'snapshot'
          ? {
              ...textTarget.previous,
              text: textTarget.text,
              textUpdate: event.textUpdate,
              endTs: event.endTs ?? event.ts,
              ...(event.forkPointId ? { forkPointId: event.forkPointId } : {}),
            }
          : appendTranscriptText(
              textTarget.previous,
              textTarget.text,
              event.endTs ?? event.ts,
              event.forkPointId,
            );
      events = replaceChunkedSequenceAt(events, textTarget.index, merged);
      indexes = replaceIndexedEvent(indexes, textTarget.previous, merged, writableIndexes);
      recordChange(textTarget.index);
      recordPrimaryTextChange(merged, textTarget.index);
      estimatedCost = estimateReplacedTranscriptEventCost(
        estimatedCost,
        textTarget.previous,
        merged,
      );
      continue;
    }

    // A tool call streams partial snapshots under one toolUseId. Parallel
    // calls interleave their snapshots, so merge by id wherever the earlier
    // snapshot landed; merging only at the tail appends duplicate rows whose
    // missing results then read as running for the whole session. One stable
    // event per call keeps renderer and replay in agreement.
    const mergeTarget = toolCallMergeTarget(events, indexes, event);
    if (mergeTarget) {
      const mergedCall = mergeToolCall(mergeTarget.existing, event);
      events = replaceChunkedSequenceAt(events, mergeTarget.index, mergedCall);
      indexes = replaceIndexedEvent(indexes, mergeTarget.existing, mergedCall, writableIndexes);
      recordChange(mergeTarget.index);
      estimatedCost = estimateReplacedTranscriptEventCost(
        estimatedCost,
        mergeTarget.existing,
        mergedCall,
      );
      continue;
    }

    const changedIndex = events.length;
    events = replaceChunkedSequenceSuffix(events, changedIndex, [event]);
    recordChange(changedIndex);
    recordPrimaryTextChange(event, changedIndex);
    eventIds = appendEventId(event.id);
    indexes = appendIndexes(indexes, event, changedIndex, writableIndexes);
    estimatedCost = estimateAppendedTranscriptCost(estimatedCost, event);
  }

  if (firstChangedIndex !== undefined) {
    registerTranscriptRuntime(events, eventIds, indexes);
  }

  return {
    events: firstChangedIndex === undefined ? previous : events,
    estimatedCost,
    change:
      firstChangedIndex === undefined
        ? null
        : {
            kind: 'append',
            previousLength: previous.length,
            firstChangedIndex,
            ...(primaryTextChangedIndex !== undefined ? { primaryTextChangedIndex } : {}),
          },
  };
}

/**
 * Proven appends/prepends retain chunk identity; resets rebuild the index.
 */
export function normalizeTranscriptUpdate(
  previous: TranscriptEvent[],
  next: TranscriptEvent[],
  mutation: TranscriptMutationChange,
): TranscriptEvent[] {
  const existing = transcriptRuntimes.get(next);
  if (existing) return next;

  if (mutation.previousLength !== previous.length) {
    throw new RangeError('Transcript mutation previousLength does not match retained state.');
  }

  if (mutation.kind === 'reset') return buildTranscriptRuntime(next).events;

  const previousRuntime = transcriptRuntime(previous);
  if (mutation.kind === 'prepend') {
    if (next.length !== previous.length + mutation.insertedCount) {
      throw new RangeError('Transcript prepend length does not match insertedCount.');
    }
    const inserted = next.slice(
      mutation.firstChangedIndex,
      mutation.firstChangedIndex + mutation.insertedCount,
    );
    const insertedIndexes = buildIndexes(inserted);
    const events = insertChunkedSequence(
      previousRuntime.events,
      mutation.firstChangedIndex,
      inserted,
    );
    const insertedFirstUserIndex = insertedIndexes.firstUserIndex;
    const previousFirstUserIndex = previousRuntime.indexes.firstUserIndex;
    const shiftedPreviousFirstUserIndex = shiftIndexForInsertion(
      previousFirstUserIndex,
      mutation.firstChangedIndex,
      mutation.insertedCount,
    );
    const absoluteInsertedFirstUserIndex =
      insertedFirstUserIndex === undefined
        ? undefined
        : mutation.firstChangedIndex + insertedFirstUserIndex;
    const insertedUserComesFirst =
      absoluteInsertedFirstUserIndex !== undefined &&
      (shiftedPreviousFirstUserIndex === undefined ||
        absoluteInsertedFirstUserIndex < shiftedPreviousFirstUserIndex);
    registerTranscriptRuntime(events, addEventIds(previousRuntime.eventIds, inserted), {
      firstUserEvent: insertedUserComesFirst
        ? insertedIndexes.firstUserEvent
        : previousRuntime.indexes.firstUserEvent,
      firstUserIndex: insertedUserComesFirst
        ? absoluteInsertedFirstUserIndex
        : shiftedPreviousFirstUserIndex,
      latestActivityBySource: mergeLatestActivityIndexes(
        insertedIndexes.latestActivityBySource,
        previousRuntime.indexes.latestActivityBySource,
      ),
      childSpawns: mergeChildSpawnIndexes(
        insertedIndexes.childSpawns,
        previousRuntime.indexes.childSpawns,
      ),
      toolCallIndexByUseId: mergePositionIndexes(
        insertedIndexes.toolCallIndexByUseId,
        previousRuntime.indexes.toolCallIndexByUseId,
        mutation.firstChangedIndex,
        mutation.insertedCount,
      ),
      textIndexByMessageId: mergePositionIndexes(
        insertedIndexes.textIndexByMessageId,
        previousRuntime.indexes.textIndexByMessageId,
        mutation.firstChangedIndex,
        mutation.insertedCount,
      ),
    });
    return events;
  }

  const replacement = next.slice(mutation.firstChangedIndex);
  const events = replaceChunkedSequenceSuffix(
    previousRuntime.events,
    mutation.firstChangedIndex,
    replacement,
  );
  return buildTranscriptRuntime(events).events;
}

export function firstUserTranscriptEvent(
  events: readonly TranscriptEvent[],
): TranscriptEvent | undefined {
  return transcriptRuntime(events).indexes.firstUserEvent;
}

export function latestTranscriptActivityForSource(
  events: readonly TranscriptEvent[],
  sourceSessionId: string,
): TranscriptEvent | undefined {
  return transcriptRuntime(events).indexes.latestActivityBySource.get(sourceSessionId);
}

// The index keeps its map until a spawn touches it, so the same map always means
// the same spawns and readers can compare this list by reference.
const spawnLists = new WeakMap<ReadonlyMap<string, TranscriptEvent>, readonly TranscriptEvent[]>();

export function childSpawnTranscriptEvents(
  events: readonly TranscriptEvent[],
): readonly TranscriptEvent[] {
  const { childSpawns } = transcriptRuntime(events).indexes;
  let spawns = spawnLists.get(childSpawns);
  if (!spawns) {
    spawns = [...childSpawns.values()];
    spawnLists.set(childSpawns, spawns);
  }
  return spawns;
}

function transcriptRuntime(events: readonly TranscriptEvent[]): TranscriptRuntime {
  return transcriptRuntimes.get(events) ?? buildTranscriptRuntime(events);
}

function buildTranscriptRuntime(source: readonly TranscriptEvent[]): TranscriptRuntime {
  const events = asChunkedSequence(source);
  let eventIds = emptyEventIdIndex();
  for (const event of events) eventIds = addEventId(eventIds, event.id);
  const runtime = registerTranscriptRuntime(events, eventIds, buildIndexes(events));
  if (events !== source) transcriptRuntimes.set(source, runtime);
  return runtime;
}

function registerTranscriptRuntime(
  events: TranscriptEvent[],
  eventIds: EventIdIndex,
  indexes: TranscriptIndexes,
): TranscriptRuntime {
  const runtime = { events, eventIds, indexes };
  transcriptRuntimes.set(events, runtime);
  return runtime;
}

function buildIndexes(events: readonly TranscriptEvent[]): TranscriptIndexes {
  let firstUserEvent: TranscriptEvent | undefined;
  let firstUserIndex: number | undefined;
  const latestActivityBySource = new Map<string, TranscriptEvent>();
  const childSpawns = new Map<string, TranscriptEvent>();
  const toolCallIndexByUseId = new Map<string, number>();
  const textIndexByMessageId = new Map<string, number>();
  for (let index = 0; index < events.length; index += 1) {
    const event = events.at(index);
    if (!event) continue;
    if (!firstUserEvent && event.author === 'user') {
      firstUserEvent = event;
      firstUserIndex = index;
    }
    if (
      isChildActivityEvent(event) &&
      isNewerActivity(event, latestActivityBySource.get(event.sourceSessionId))
    ) {
      latestActivityBySource.set(event.sourceSessionId, event);
    }
    if (isChildSpawnEvent(event)) {
      const key = childSpawnKey(event);
      const existing = childSpawns.get(key);
      childSpawns.set(key, existing ? mergeChildSessionSpawn(existing, event) : event);
    }
    if (event.kind === 'tool_call' && event.toolUseId) {
      toolCallIndexByUseId.set(toolCallIndexKey(event.sourceSessionId, event.toolUseId), index);
    }
    const messageKey = textMessageKey(event);
    if (messageKey) textIndexByMessageId.set(messageKey, index);
  }
  return {
    firstUserEvent,
    firstUserIndex,
    latestActivityBySource,
    childSpawns,
    toolCallIndexByUseId,
    textIndexByMessageId,
  };
}

function appendIndexes(
  indexes: TranscriptIndexes,
  event: TranscriptEvent,
  eventIndex: number,
  writable: WritableIndexMaps,
): TranscriptIndexes {
  const firstUserEvent = indexes.firstUserEvent ?? (event.author === 'user' ? event : undefined);
  const firstUserIndex =
    indexes.firstUserIndex ?? (event.author === 'user' ? eventIndex : undefined);
  let latestActivityBySource = indexes.latestActivityBySource;
  if (
    isChildActivityEvent(event) &&
    isNewerActivity(event, latestActivityBySource.get(event.sourceSessionId))
  ) {
    const updated = writable.latestActivityBySource();
    updated.set(event.sourceSessionId, event);
    latestActivityBySource = updated;
  }
  let childSpawns = indexes.childSpawns;
  if (isChildSpawnEvent(event)) {
    const key = childSpawnKey(event);
    const existing = childSpawns.get(key);
    const updated = writable.childSpawns();
    updated.set(key, existing ? mergeChildSessionSpawn(existing, event) : event);
    childSpawns = updated;
  }
  let toolCallIndexByUseId = indexes.toolCallIndexByUseId;
  if (event.kind === 'tool_call' && event.toolUseId) {
    const updated = writable.toolCallIndexByUseId();
    updated.set(toolCallIndexKey(event.sourceSessionId, event.toolUseId), eventIndex);
    toolCallIndexByUseId = updated;
  }
  let textIndexByMessageId = indexes.textIndexByMessageId;
  const messageKey = textMessageKey(event);
  if (messageKey) {
    const updated = writable.textIndexByMessageId();
    updated.set(messageKey, eventIndex);
    textIndexByMessageId = updated;
  }
  return {
    firstUserEvent,
    firstUserIndex,
    latestActivityBySource,
    childSpawns,
    toolCallIndexByUseId,
    textIndexByMessageId,
  };
}

// Identity-based swap of one indexed event for its replacement. Position-free:
// the merge target may sit anywhere in the transcript once parallel tool-call
// snapshots merge by toolUseId rather than only at the tail.
function replaceIndexedEvent(
  indexes: TranscriptIndexes,
  previous: TranscriptEvent,
  next: TranscriptEvent,
  writable: WritableIndexMaps,
): TranscriptIndexes {
  let latestActivityBySource = indexes.latestActivityBySource;
  const latestActivity = latestActivityBySource.get(previous.sourceSessionId);
  if (
    latestActivity === previous ||
    (isChildActivityEvent(next) && isNewerActivity(next, latestActivity))
  ) {
    const updated = writable.latestActivityBySource();
    if (isChildActivityEvent(next)) updated.set(next.sourceSessionId, next);
    else updated.delete(previous.sourceSessionId);
    latestActivityBySource = updated;
  }

  let childSpawns = indexes.childSpawns;
  const previousKey = isChildSpawnEvent(previous) ? childSpawnKey(previous) : undefined;
  const nextKey = isChildSpawnEvent(next) ? childSpawnKey(next) : undefined;
  if (previousKey || nextKey) {
    const updated = writable.childSpawns();
    if (previousKey && previousKey !== nextKey) updated.delete(previousKey);
    if (nextKey) {
      const existing = updated.get(nextKey);
      updated.set(nextKey, existing ? mergeChildSessionSpawn(existing, next) : next);
    }
    childSpawns = updated;
  }
  return { ...indexes, latestActivityBySource, childSpawns };
}

function mergeLatestActivityIndexes(
  older: ReadonlyMap<string, TranscriptEvent>,
  newer: ReadonlyMap<string, TranscriptEvent>,
): ReadonlyMap<string, TranscriptEvent> {
  const merged = new Map(older);
  for (const [sourceSessionId, event] of newer) {
    if (isNewerActivity(event, merged.get(sourceSessionId))) merged.set(sourceSessionId, event);
  }
  return merged;
}

function mergeChildSpawnIndexes(
  older: ReadonlyMap<string, TranscriptEvent>,
  newer: ReadonlyMap<string, TranscriptEvent>,
): ReadonlyMap<string, TranscriptEvent> {
  const merged = new Map(older);
  for (const [key, event] of newer) {
    const existing = merged.get(key);
    merged.set(key, existing ? mergeChildSessionSpawn(existing, event) : event);
  }
  return merged;
}

// Older pages insert before the retained window, so retained positions shift.
// On a boundary collision the retained (newer) copy stays the merge target.
function mergePositionIndexes(
  inserted: ReadonlyMap<string, number>,
  retained: ReadonlyMap<string, number>,
  insertionIndex: number,
  insertedCount: number,
): ReadonlyMap<string, number> {
  if (inserted.size === 0 && retained.size === 0) return retained;
  const merged = new Map<string, number>();
  for (const [id, index] of inserted) merged.set(id, insertionIndex + index);
  for (const [id, index] of retained) {
    merged.set(id, index >= insertionIndex ? index + insertedCount : index);
  }
  return merged;
}

function isChildActivityEvent(event: TranscriptEvent): boolean {
  return event.author !== 'user' && !(event.kind === 'tool_result' && !event.isError);
}

function isNewerActivity(event: TranscriptEvent, previous: TranscriptEvent | undefined): boolean {
  return previous === undefined || (event.endTs ?? event.ts) >= (previous.endTs ?? previous.ts);
}

function isChildSpawnEvent(event: TranscriptEvent): boolean {
  return event.kind === 'tool_call' && isChildSessionTool(event.toolName, event.toolArgs);
}

function childSpawnKey(event: TranscriptEvent): string {
  return event.toolUseId ?? event.id;
}

// Scoped by source session: two sessions streaming calls that reuse the same
// provider id must never steal each other's merge target.
export function toolCallIndexKey(sourceSessionId: string, toolUseId: string): string {
  return `${sourceSessionId}\n${toolUseId}`;
}

function emptyEventIdIndex(): EventIdIndex {
  return { buckets: new Array<ReadonlySet<string> | undefined>(EVENT_ID_BUCKET_COUNT) };
}

function hasEventId(index: EventIdIndex, eventId: string): boolean {
  return index.buckets[eventIdBucket(eventId)]?.has(eventId) ?? false;
}

function addEventIds(index: EventIdIndex, events: readonly TranscriptEvent[]): EventIdIndex {
  let next = index;
  for (const event of events) {
    if (!hasEventId(next, event.id)) next = addEventId(next, event.id);
  }
  return next;
}

function batchEventIdIndex(index: EventIdIndex): (eventId: string) => EventIdIndex {
  let buckets: (ReadonlySet<string> | undefined)[] | undefined;
  const owned = new Map<number, Set<string>>();
  return (eventId) => {
    buckets ??= index.buckets.slice();
    const bucketIndex = eventIdBucket(eventId);
    let bucket = owned.get(bucketIndex);
    if (!bucket) {
      bucket = new Set(buckets[bucketIndex]);
      owned.set(bucketIndex, bucket);
      buckets[bucketIndex] = bucket;
    }
    bucket.add(eventId);
    return { buckets };
  };
}

function addEventId(index: EventIdIndex, eventId: string): EventIdIndex {
  const bucketIndex = eventIdBucket(eventId);
  const previousBucket = index.buckets[bucketIndex];
  if (previousBucket?.has(eventId)) return index;
  const buckets = index.buckets.slice();
  const bucket = new Set(previousBucket);
  bucket.add(eventId);
  buckets[bucketIndex] = bucket;
  return { buckets };
}

function eventIdBucket(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) & (EVENT_ID_BUCKET_COUNT - 1);
}

/** A later snapshot of the same call, folded into the one already shown. */
export function mergeToolCall(existing: TranscriptEvent, next: TranscriptEvent): TranscriptEvent {
  const toolName = next.toolName ?? existing.toolName;
  let canvasActivity = next.canvasActivity ?? existing.canvasActivity;
  if (existing.canvasActivity?.designIds.length && !next.canvasActivity?.designIds.length) {
    canvasActivity = existing.canvasActivity;
  }
  const merged: TranscriptEvent = {
    ...existing,
    ...(toolName !== undefined ? { toolName } : {}),
    toolArgs: mergeToolArgs(existing.toolArgs, next.toolArgs),
    ...(next.text !== undefined ? { text: next.text } : {}),
    ...(canvasActivity ? { canvasActivity } : {}),
    endTs: next.endTs ?? next.ts,
  };
  // A live-only snapshot becomes durable once the stored call joins it.
  if (!next.transient) delete merged.transient;
  return merged;
}

function mergeToolArgs(previous: unknown, next: unknown): unknown {
  if (isPlainRecord(previous) && isPlainRecord(next)) return { ...previous, ...next };
  return next ?? previous;
}

function shiftIndexForInsertion(
  index: number | undefined,
  insertionIndex: number,
  insertedCount: number,
): number | undefined {
  if (index === undefined) return undefined;
  return index >= insertionIndex ? index + insertedCount : index;
}

// The same spoken row, said further. A closing notification can repeat with
// more text than the one before it; anything else with an id already in the
// transcript is the duplicate it looks like.
function grownSpokenRow(
  events: readonly TranscriptEvent[],
  event: TranscriptEvent,
): { index: number; existing: TranscriptEvent; merged: TranscriptEvent } | undefined {
  if (!event.spoken || !event.text) return undefined;
  const index = events.findLastIndex((candidate) => candidate.id === event.id);
  const existing = events.at(index);
  if (index < 0 || !existing?.spoken) return undefined;
  const text = existing.text ?? '';
  if (event.text === text || !event.text.startsWith(text)) return undefined;
  return { index, existing, merged: { ...existing, text: event.text } };
}

function textMergeTarget(
  events: readonly TranscriptEvent[],
  indexes: TranscriptIndexes,
  next: TranscriptEvent,
): { index: number; previous: TranscriptEvent; text: string } | undefined {
  const messageKey = textMessageKey(next);
  const index = messageKey ? indexes.textIndexByMessageId.get(messageKey) : events.length - 1;
  const previous = index === undefined ? undefined : events.at(index);
  if (
    index !== undefined &&
    previous !== undefined &&
    !next.author &&
    // A spoken line is a whole utterance, not a token fragment. Keep it
    // separate from adjacent spoken rows and streamed provider text.
    !previous.spoken &&
    !next.spoken &&
    previous.kind === next.kind &&
    (messageKey
      ? textMessageKey(previous) === messageKey
      : previous.sourceSessionId === next.sourceSessionId) &&
    previous.textUpdate?.messageId === next.textUpdate?.messageId &&
    previous.author === next.author &&
    (next.kind === 'text' || next.kind === 'thinking') &&
    typeof next.text === 'string' &&
    (next.text.length > 0 || next.textUpdate?.kind === 'snapshot') &&
    !next.toolName
  ) {
    return { index, previous, text: next.text };
  }
  return undefined;
}

// The one earlier snapshot of a streamed call, wherever it landed. The index
// and the sequence are maintained together; a stale hit is treated as no
// match so the event appends instead of merging into a stranger.
function toolCallMergeTarget(
  events: readonly TranscriptEvent[],
  indexes: TranscriptIndexes,
  next: TranscriptEvent,
): { index: number; existing: TranscriptEvent } | undefined {
  if (next.author || next.kind !== 'tool_call' || !next.toolUseId) return undefined;
  const index = indexes.toolCallIndexByUseId.get(
    toolCallIndexKey(next.sourceSessionId, next.toolUseId),
  );
  if (index === undefined) return undefined;
  const existing = events.at(index);
  if (existing?.kind !== 'tool_call') return undefined;
  if (existing.toolUseId !== next.toolUseId) return undefined;
  if (existing.sourceSessionId !== next.sourceSessionId) return undefined;
  return { index, existing };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
