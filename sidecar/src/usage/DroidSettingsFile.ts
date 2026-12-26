import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { isPathInside } from './isPathInside.js';

import type { OpaqueUsageCursor, OpaqueUsageSourceStore } from './UsageSourceContract.js';
import { COUNT_KEYS, completeSum, count } from './tokenCounts.js';
import type { UsageEvent, UsageTokenCounts } from './types.js';

const ADAPTER_NAME = 'droid-settings';
const ADAPTER_VERSION = 3;
const MAX_DATE_MS = 8_640_000_000_000_000;
const AUDIT_INTERVAL_MS = 6 * 60 * 60 * 1_000;

class MalformedSettingsError extends Error {}

interface FileVerification {
  contentHash: string;
  fileIdentity: string;
  fileSize: number;
  mtimeMs: number;
  verifiedAtMs: number;
}

interface FileState extends FileVerification {
  mode: 'total' | 'byModel';
  highWater: Record<string, UsageTokenCounts>;
}

interface FileMetadata {
  sourcePath: string;
  sessionId: string;
  fileIdentity: string;
  fileSize: number;
  mtimeMs: number;
}

interface StatMetadata {
  dev: number | bigint;
  ino: number | bigint;
  size: number;
  mtimeMs: number;
}

interface FileObservation extends FileMetadata {
  model: string | null;
  totals: UsageTokenCounts;
  byModel: Record<string, unknown> | null;
  verifiedAtMs: number;
}

export interface DroidSettingsStore extends OpaqueUsageSourceStore {
  replaceUsageSource: OpaqueUsageSourceStore['ingestUsageSource'];
}

export type DroidSettingsFileResult =
  | { kind: 'processed'; discovered: boolean; insertedEvents: number }
  | { kind: 'malformed' | 'oversized' | 'retry' | 'unavailable' };

export async function ingestDroidSettingsFile(
  store: DroidSettingsStore,
  root: string,
  candidate: string,
  maxFileBytes: number,
  forceRead = false,
): Promise<DroidSettingsFileResult> {
  try {
    const metadata = await readMetadata(root, candidate);
    if (metadata === null) return { kind: 'unavailable' };
    const cursor = store.usageSourceCursor(metadata.sourcePath, ADAPTER_NAME);
    const previous = restoreFileState(cursor, metadata.sourcePath);
    if (
      !forceRead &&
      cursor?.adapterVersion === ADAPTER_VERSION &&
      previous &&
      unchanged(metadata, previous) &&
      !auditDue(previous.verifiedAtMs)
    ) {
      return { kind: 'processed', discovered: false, insertedEvents: 0 };
    }
    const observation = await readStableObservation(metadata, maxFileBytes);
    if (observation === 'oversized') return { kind: 'oversized' };
    if (observation === null) return { kind: 'retry' };
    const replaceHistory = cursor !== null && previous === null;
    const mode = previous?.mode ?? (observation.byModel ? 'byModel' : 'total');
    const counters: [string, UsageTokenCounts][] = [];
    if (mode === 'byModel' && observation.byModel) {
      for (const [model, value] of Object.entries(observation.byModel)) {
        const counts = object(value);
        if (!counts || !boundedText(model, 160)) {
          throw new MalformedSettingsError('Droid settings model usage is invalid.');
        }
        counters.push([model, normalizeCounts(droidRawCounts(counts))]);
      }
      counters.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    } else if (mode === 'total') {
      counters.push(['total', observation.totals]);
    }
    // A byModel file caught mid-rewrite without its breakdown commits an
    // empty batch, so the cursor advances instead of re-reading forever.
    const contentHash = hash(
      JSON.stringify([mode === 'total' ? observation.model : null, counters]),
    );
    const highWater = new Map(Object.entries(previous?.highWater ?? {}));
    const events: UsageEvent[] = [];
    for (const [key, current] of counters) {
      const baseline = highWater.get(key);
      const counts = delta(current, baseline);
      if (hasUsage(counts)) {
        const model = mode === 'byModel' ? key : observation.model;
        events.push(droidEvent(observation, counts, model, key, contentHash));
      }
      highWater.set(
        key,
        mapCounts(current, (field, value) => {
          const prior = baseline?.[field] ?? null;
          if (value === null || prior === null) return value ?? prior;
          return Math.max(prior, value);
        }),
      );
    }
    const batch = {
      expectedCursor: cursor,
      nextCursor: {
        sourcePath: observation.sourcePath,
        sourceId: observation.sessionId,
        adapterName: ADAPTER_NAME,
        adapterVersion: ADAPTER_VERSION,
        state: JSON.stringify({
          contentHash,
          fileIdentity: observation.fileIdentity,
          fileSize: observation.fileSize,
          mtimeMs: observation.mtimeMs,
          verifiedAtMs: observation.verifiedAtMs,
          mode,
          highWater: Object.fromEntries(highWater),
        } satisfies FileState),
      },
      reset: cursor !== null && cursor.adapterVersion !== ADAPTER_VERSION,
      events,
    };
    const committed = replaceHistory
      ? store.replaceUsageSource(batch)
      : store.ingestUsageSource(batch);
    return {
      kind: 'processed',
      discovered: cursor === null,
      insertedEvents: committed.insertedEvents,
    };
  } catch (error) {
    if (isUnavailable(error)) return { kind: 'unavailable' };
    if (error instanceof SyntaxError || error instanceof MalformedSettingsError) {
      return { kind: 'malformed' };
    }
    throw error;
  }
}

async function readStableObservation(
  metadata: FileMetadata,
  maxBytes: number,
): Promise<FileObservation | 'oversized' | null> {
  try {
    return await readObservation(metadata, maxBytes);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    await new Promise<void>((resolve) => setImmediate(resolve));
    return await readObservation(metadata, maxBytes);
  }
}

async function readObservation(
  metadata: FileMetadata,
  maxBytes: number,
): Promise<FileObservation | 'oversized' | null> {
  const handle = await open(metadata.sourcePath, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile()) return null;
    if (before.size > maxBytes) return 'oversized';
    if (!sameMetadata(metadata, before)) return null;
    const bytes = Buffer.alloc(Math.min(maxBytes + 1, before.size + 1));
    let bytesRead = 0;
    while (bytesRead < bytes.length) {
      const read = await handle.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
      if (read.bytesRead === 0) break;
      bytesRead += read.bytesRead;
    }
    if (bytesRead > maxBytes) return 'oversized';
    const after = await handle.stat();
    if (
      identity(before) !== identity(after) ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs
    ) {
      return null;
    }
    const value: unknown = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
    const record = object(value);
    const usage = object(record?.tokenUsage);
    if (!record || !usage) {
      throw new MalformedSettingsError('Droid settings token usage is missing.');
    }
    const tsMs = timestamp(after.mtimeMs);
    if (tsMs === null) {
      throw new MalformedSettingsError('Droid settings metadata is invalid.');
    }
    const model = boundedText(record.model, 160);
    const byModel = object(usage.byModel);
    return {
      ...metadata,
      fileIdentity: identity(after),
      fileSize: after.size,
      mtimeMs: tsMs,
      model,
      totals: normalizeCounts(droidRawCounts(usage)),
      byModel: byModel && Object.keys(byModel).length > 0 ? byModel : null,
      verifiedAtMs: timestamp(Date.now()) ?? tsMs,
    };
  } finally {
    await handle.close();
  }
}

async function readMetadata(root: string, candidate: string): Promise<FileMetadata | null> {
  const stats = await lstat(candidate);
  if (!stats.isFile() || stats.isSymbolicLink()) return null;
  const sourcePath = await realpath(candidate);
  if (!isPathInside(root, sourcePath)) return null;
  const mtimeMs = timestamp(stats.mtimeMs);
  if (mtimeMs === null || !Number.isSafeInteger(stats.size) || stats.size < 0) return null;
  return {
    sourcePath,
    sessionId: sourceId(sourcePath),
    fileIdentity: identity(stats),
    fileSize: stats.size,
    mtimeMs,
  };
}

function droidEvent(
  observation: FileObservation,
  counts: UsageTokenCounts,
  model: string | null,
  counterKey: string,
  contentHash: string,
): UsageEvent {
  return {
    dedupeKey: `droid-settings:${hash(`${observation.sourcePath}\0${counterKey}\0${contentHash}`)}`,
    harnessId: 'droid',
    harnessDisplayName: 'Droid',
    sourceId: observation.sessionId,
    sessionId: observation.sessionId,
    project: null,
    sessionStartedAtMs: null,
    tsMs: observation.mtimeMs,
    model,
    serviceTier: null,
    ...counts,
    providerCostMicrousd: null,
    estimatedCostMicrousd: null,
    pricingVersion: null,
  };
}

function droidRawCounts(value: Record<string, unknown>): UsageTokenCounts {
  return {
    inputTokens: count(value.inputTokens),
    outputTokens: count(value.outputTokens),
    cacheWriteTokens: count(value.cacheCreationTokens),
    cacheReadTokens: count(value.cacheReadTokens),
    reasoningTokens: count(value.thinkingTokens),
  };
}

function normalizeCounts(raw: UsageTokenCounts): UsageTokenCounts {
  return {
    inputTokens: completeSum(raw.inputTokens, raw.cacheReadTokens, raw.cacheWriteTokens),
    outputTokens: completeSum(raw.outputTokens, raw.reasoningTokens),
    cacheWriteTokens: raw.cacheWriteTokens,
    cacheReadTokens: raw.cacheReadTokens,
    reasoningTokens: raw.reasoningTokens,
  };
}

function unchanged(current: FileMetadata, previous: FileState): boolean {
  return (
    current.fileIdentity === previous.fileIdentity &&
    current.fileSize === previous.fileSize &&
    current.mtimeMs === previous.mtimeMs
  );
}

function sameMetadata(current: FileMetadata, stats: StatMetadata): boolean {
  return (
    current.fileIdentity === identity(stats) &&
    current.fileSize === stats.size &&
    current.mtimeMs === timestamp(stats.mtimeMs)
  );
}

function auditDue(verifiedAtMs: number): boolean {
  const now = Date.now();
  return (
    !Number.isSafeInteger(now) || now < verifiedAtMs || now - verifiedAtMs >= AUDIT_INTERVAL_MS
  );
}

function delta(current: UsageTokenCounts, previous?: UsageTokenCounts): UsageTokenCounts {
  const counts = mapCounts(current, (key, value) =>
    value === null ? null : Math.max(0, value - (previous?.[key] ?? 0)),
  );
  if (counts.inputTokens !== null) {
    if (counts.cacheReadTokens !== null) {
      counts.cacheReadTokens = Math.min(counts.cacheReadTokens, counts.inputTokens);
    }
    if (counts.cacheWriteTokens !== null) {
      const remainingInput = counts.inputTokens - (counts.cacheReadTokens ?? 0);
      counts.cacheWriteTokens = Math.min(counts.cacheWriteTokens, remainingInput);
    }
  }
  if (counts.outputTokens !== null && counts.reasoningTokens !== null) {
    counts.reasoningTokens = Math.min(counts.reasoningTokens, counts.outputTokens);
  }
  return counts;
}

function mapCounts(
  value: UsageTokenCounts,
  project: (key: keyof UsageTokenCounts, value: number | null) => number | null,
): UsageTokenCounts {
  return {
    inputTokens: project('inputTokens', value.inputTokens),
    outputTokens: project('outputTokens', value.outputTokens),
    cacheWriteTokens: project('cacheWriteTokens', value.cacheWriteTokens),
    cacheReadTokens: project('cacheReadTokens', value.cacheReadTokens),
    reasoningTokens: project('reasoningTokens', value.reasoningTokens),
  };
}

function restoreFileState(cursor: OpaqueUsageCursor | null, sourcePath: string): FileState | null {
  if (!cursor) return null;
  if (cursor.sourceId !== sourceId(sourcePath) || cursor.adapterName !== ADAPTER_NAME) {
    throw cursorError(sourcePath);
  }
  const value = parseObject(cursor.state);
  if (
    typeof value?.contentHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.contentHash) ||
    typeof value.fileIdentity !== 'string' ||
    value.fileIdentity.length > 128 ||
    !validNonnegativeInteger(value.fileSize) ||
    !validTimestamp(value.mtimeMs) ||
    !validTimestamp(value.verifiedAtMs)
  ) {
    throw cursorError(sourcePath);
  }
  const verification = {
    contentHash: value.contentHash,
    fileIdentity: value.fileIdentity,
    fileSize: Number(value.fileSize),
    mtimeMs: Number(value.mtimeMs),
    verifiedAtMs: Number(value.verifiedAtMs),
  };
  if (cursor.adapterVersion === 2 && validNonnegativeInteger(value.generation)) {
    if (Number(value.generation) > 0) return null;
    const totals = object(value.totals);
    const baseline = totals && restoreCounts(totals);
    if (baseline) return { ...verification, mode: 'total', highWater: { total: baseline } };
  }
  if (
    cursor.adapterVersion === ADAPTER_VERSION &&
    (value.mode === 'total' || value.mode === 'byModel')
  ) {
    const highWater = object(value.highWater);
    if (highWater) {
      const entries = Object.entries(highWater);
      if (
        entries.length > 0 &&
        (value.mode !== 'total' || (entries.length === 1 && entries[0]?.[0] === 'total'))
      ) {
        const countsByKey: [string, UsageTokenCounts][] = [];
        for (const [key, entry] of entries) {
          const counts = object(entry);
          const restored = counts && restoreCounts(counts);
          if (!boundedText(key, 160) || !restored) throw cursorError(sourcePath);
          countsByKey.push([key, restored]);
        }
        return { ...verification, mode: value.mode, highWater: Object.fromEntries(countsByKey) };
      }
    }
  }
  throw cursorError(sourcePath);
}

function restoreCounts(value: Record<string, unknown>): UsageTokenCounts | null {
  if (COUNT_KEYS.some((key) => value[key] !== null && count(value[key]) === null)) return null;
  return {
    inputTokens: count(value.inputTokens),
    outputTokens: count(value.outputTokens),
    cacheWriteTokens: count(value.cacheWriteTokens),
    cacheReadTokens: count(value.cacheReadTokens),
    reasoningTokens: count(value.reasoningTokens),
  };
}

function hasUsage(value: UsageTokenCounts): boolean {
  return COUNT_KEYS.some((key) => (value[key] ?? 0) > 0);
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseObject(value: string): Record<string, unknown> | null {
  try {
    return object(JSON.parse(value));
  } catch {
    return null;
  }
}

function boundedText(value: unknown, max: number): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    !value.includes('\0')
    ? value
    : null;
}

function timestamp(value: number): number | null {
  const rounded = Math.trunc(value);
  return Number.isSafeInteger(rounded) && rounded >= 0 && rounded <= MAX_DATE_MS ? rounded : null;
}

function validNonnegativeInteger(value: unknown): boolean {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function validTimestamp(value: unknown): boolean {
  return validNonnegativeInteger(value) && Number(value) <= MAX_DATE_MS;
}

function identity(stats: { dev: number | bigint; ino: number | bigint }): string {
  return `${String(stats.dev)}:${String(stats.ino)}`;
}

function sourceId(path: string): string {
  return `droid-settings:${hash(path)}`;
}

function hash(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function cursorError(sourcePath: string): Error {
  return new Error(
    `Droid settings cursor for ${sourcePath} is incompatible. Back up and remove usage.sqlite, then restart DROIDEX to rebuild it.`,
  );
}

function isUnavailable(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(String(error.code))
  );
}
