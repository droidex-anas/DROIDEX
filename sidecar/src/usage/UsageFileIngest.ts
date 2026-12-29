import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import { isPathInside } from './isPathInside.js';

import type { UsageDatabase, UsageCursorAdvance } from './UsageDatabase.js';
import { isCompressedCodexRollout, type UsageSourceFile } from './UsageDiscovery.js';
import type { OpaqueUsageSourceStore } from './UsageSourceContract.js';
import { ingestGrokUsageFile } from './grokUsageFile.js';
import { createUsageParserState, parseUsageRecord } from './parsers.js';
import type { UsageEvent, UsageParserName, UsageParserState } from './types.js';
import { restoreUsageParserState } from './types.js';

const DEFAULT_MAX_RECORD_BYTES = 1024 * 1024;
const MAX_READ_BYTES = 4 * 1024 * 1024;
const MAX_RECORDS_PER_PASS = 2_048;
const COMPRESSED_CODEX_ADAPTER = 'codex-zstd';

export class UsageIngestResetRequiredError extends Error {
  constructor(readonly sourceId: string) {
    super(`Usage source ${sourceId} requires a local ledger reset and rebuild.`);
  }
}

export async function ingestUsageFile(
  file: UsageSourceFile,
  database: Pick<UsageDatabase, 'cursor' | 'ingest'> & OpaqueUsageSourceStore,
) {
  const candidate = await lstat(file.path);
  if (candidate.isSymbolicLink() || !candidate.isFile()) return null;
  if (file.parserName === 'grok') {
    const path = await realpath(file.path);
    return isPathInside(file.rootPath, path)
      ? ingestGrokUsageFile(path, candidate, database)
      : null;
  }
  const candidateId = sourceId(file.parserName, file.path);
  const parserState = createUsageParserState(file.parserName);
  const compressed = isCompressedCodexRollout(file.parserName, file.path);
  if (
    !compressed &&
    isUnchangedCompleteFile(database.cursor(file.path), candidate, candidateId, parserState)
  )
    return null;

  const canonicalPath = await realpath(file.path);
  if (!isPathInside(file.rootPath, canonicalPath)) return null;
  if (compressed) return ingestCompressedCodexRollout(canonicalPath, candidate, database);
  const handle = await open(canonicalPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile()) return null;
    const id = sourceId(file.parserName, canonicalPath);
    const expected = database.cursor(canonicalPath);
    if (
      expected &&
      (expected.sourceId !== id ||
        expected.parserName !== file.parserName ||
        expected.parserVersion !== parserState.parserVersion)
    ) {
      throw new UsageIngestResetRequiredError(id);
    }
    const identity = fileIdentity(before, id);
    const observedMtime = Math.trunc(before.mtimeMs);
    const reset = expected
      ? expected.fileIdentity !== identity ||
        before.size < expected.fileSize ||
        before.size < expected.byteOffset ||
        (before.size === expected.fileSize && observedMtime !== expected.mtimeMs) ||
        !Buffer.from(expected.guard).equals(
          Buffer.from(await readGuard(handle, expected.byteOffset)),
        )
      : false;
    const offset = reset ? 0 : (expected?.byteOffset ?? 0);
    const restored =
      expected && !reset
        ? restoreUsageParserState(expected.parserName, expected.parserState)
        : null;
    if (expected && !reset && restored?.parserVersion !== expected.parserVersion) {
      throw new UsageIngestResetRequiredError(id);
    }
    let state = restored ?? parserState;
    const available = Math.max(0, before.size - offset);
    const readLength = Math.min(available, MAX_READ_BYTES);
    const bytes = Buffer.allocUnsafe(readLength);
    const read = readLength === 0 ? 0 : (await handle.read(bytes, 0, readLength, offset)).bytesRead;
    let records = bytes.subarray(0, read);
    let recordsOffset = offset;
    let completedOversized = 0;
    let discardingOversized = !reset && expected?.discardingOversized === true;
    if (discardingOversized) {
      const newline = records.indexOf(0x0a);
      if (newline === -1) {
        recordsOffset += records.length;
        records = records.subarray(records.length);
      } else {
        discardingOversized = false;
        completedOversized = 1;
        recordsOffset += newline + 1;
        records = records.subarray(newline + 1);
      }
    }
    const parsed = parseLines(records, id, file.parserName, state, DEFAULT_MAX_RECORD_BYTES);
    state = parsed.state;
    const oversizedTail =
      !discardingOversized &&
      !parsed.hasRecordBacklog &&
      records.length - parsed.consumedBytes > DEFAULT_MAX_RECORD_BYTES;
    discardingOversized ||= oversizedTail;
    const nextOffset = discardingOversized ? offset + read : recordsOffset + parsed.consumedBytes;
    const after = await handle.stat();
    if (after.size < nextOffset) throw new Error('Usage source changed while it was read.');
    const shouldCommit = !expected || reset || nextOffset > offset;
    let insertedEvents = 0;
    if (shouldCommit) {
      const nextCursor: UsageCursorAdvance = {
        sourcePath: canonicalPath,
        sourceId: id,
        fileIdentity: identity,
        byteOffset: nextOffset,
        fileSize: after.size,
        mtimeMs: Math.trunc(after.mtimeMs),
        guard: await readGuard(handle, nextOffset),
        parserName: file.parserName,
        parserVersion: parserState.parserVersion,
        parserState: JSON.stringify(state),
        discardingOversized,
      };
      const committed = database.ingest({
        expectedCursor: expected,
        nextCursor,
        reset,
        events: parsed.events,
      });
      insertedEvents = committed.insertedEvents;
    }
    return {
      insertedEvents,
      malformedRecords: parsed.malformedRecords,
      oversizedRecords: parsed.oversizedRecords + completedOversized,
      deferred: discardingOversized || nextOffset < after.size,
      continueNow: parsed.hasRecordBacklog || offset + read < after.size,
    };
  } finally {
    await handle.close();
  }
}

async function ingestCompressedCodexRollout(
  path: string,
  candidate: Stats,
  database: OpaqueUsageSourceStore,
) {
  const id = sourceId('codex', path);
  const freshState = createUsageParserState('codex');
  const expected = database.usageSourceCursor(path, COMPRESSED_CODEX_ADAPTER);
  if (
    expected &&
    (expected.sourceId !== id || expected.adapterVersion !== freshState.parserVersion)
  )
    throw new UsageIngestResetRequiredError(id);
  const saved = expected ? compressedCursorState(expected.state, id) : null;
  if (saved?.complete && matchesCompressedFile(saved, candidate, id)) return null;

  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile()) return null;
    const resume = saved !== null && matchesCompressedFile(saved, before, id);
    if (resume && saved.complete) return null;
    const skipRecords = resume ? saved.records : 0;
    let state = resume ? saved.parserState : freshState;
    const events: UsageEvent[] = [];
    let records = 0;
    let processedBytes = 0;
    let malformedRecords = 0;
    let oversizedRecords = 0;
    let recordBytes = 0;
    let recordParts: Buffer[] = [];
    let complete = true;
    const passLimit = new Error('Usage compressed pass reached its read limit.');
    const decompressor = createZstdDecompress();
    await pipeline(handle.createReadStream({ autoClose: false }), decompressor, async () => {
      for await (const chunk of decompressor.iterator({ destroyOnReturn: false })) {
        if (!Buffer.isBuffer(chunk)) throw new Error('Usage decompressor returned invalid data.');
        let start = 0;
        while (start < chunk.length) {
          const newline = chunk.indexOf(0x0a, start);
          const end = newline === -1 ? chunk.length : newline;
          if (records >= skipRecords) {
            recordBytes += end - start;
            if (recordBytes <= DEFAULT_MAX_RECORD_BYTES) {
              recordParts.push(chunk.subarray(start, end));
            } else {
              recordParts = [];
            }
          }
          if (newline === -1) break;
          start = end + 1;
          if (records < skipRecords) {
            records += 1;
            continue;
          }
          const oversized = recordBytes > DEFAULT_MAX_RECORD_BYTES;
          const bytes = oversized ? DEFAULT_MAX_RECORD_BYTES + 1 : recordBytes + 1;
          if (
            processedBytes + bytes > MAX_READ_BYTES ||
            records - skipRecords >= MAX_RECORDS_PER_PASS
          ) {
            throw passLimit;
          }
          processedBytes += bytes;
          records += 1;
          if (oversized) {
            oversizedRecords += 1;
          } else {
            const parsed = parseLine(Buffer.concat(recordParts, recordBytes), 'codex', state, id);
            if (parsed) {
              state = parsed.state;
              events.push(...parsed.events);
            } else {
              malformedRecords += 1;
            }
          }
          recordBytes = 0;
          recordParts = [];
        }
      }
    }).catch((error: unknown) => {
      if (error !== passLimit) throw error;
      complete = false;
    });
    const next = {
      fileIdentity: fileIdentity(before, id),
      fileSize: before.size,
      mtimeMs: Math.trunc(before.mtimeMs),
      records,
      complete,
      parserState: JSON.stringify(state),
    };
    if (!matchesCompressedFile(next, await lstat(path), id)) return null;
    if (records < skipRecords) throw new Error('Usage compressed cursor exceeds its source.');
    const { insertedEvents } = database.ingestUsageSource({
      expectedCursor: expected,
      nextCursor: {
        sourcePath: path,
        sourceId: id,
        adapterName: COMPRESSED_CODEX_ADAPTER,
        adapterVersion: freshState.parserVersion,
        state: JSON.stringify(next),
      },
      reset: expected !== null && !resume,
      events,
    });
    return {
      insertedEvents,
      malformedRecords,
      oversizedRecords,
      deferred: !complete,
      continueNow: !complete,
    };
  } finally {
    await handle.close();
  }
}

function compressedCursorState(serialized: string, id: string) {
  const value: unknown = JSON.parse(serialized);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('fileIdentity' in value) ||
    typeof value.fileIdentity !== 'string' ||
    !('fileSize' in value) ||
    typeof value.fileSize !== 'number' ||
    !('mtimeMs' in value) ||
    typeof value.mtimeMs !== 'number' ||
    !('records' in value) ||
    typeof value.records !== 'number' ||
    !Number.isSafeInteger(value.records) ||
    value.records < 0 ||
    !('complete' in value) ||
    typeof value.complete !== 'boolean' ||
    !('parserState' in value) ||
    typeof value.parserState !== 'string'
  )
    throw new UsageIngestResetRequiredError(id);
  const parserState = restoreUsageParserState('codex', value.parserState);
  if (!parserState) throw new UsageIngestResetRequiredError(id);
  return {
    fileIdentity: value.fileIdentity,
    fileSize: value.fileSize,
    mtimeMs: value.mtimeMs,
    records: value.records,
    complete: value.complete,
    parserState,
  };
}

function matchesCompressedFile(
  cursor: { fileIdentity: string; fileSize: number; mtimeMs: number },
  stats: Stats,
  id: string,
): boolean {
  return (
    cursor.fileIdentity === fileIdentity(stats, id) &&
    cursor.fileSize === stats.size &&
    cursor.mtimeMs === Math.trunc(stats.mtimeMs)
  );
}

function parseLines(
  bytes: Buffer,
  source: string,
  parserName: UsageParserName,
  initialState: UsageParserState,
  maxRecordBytes: number,
) {
  let state = initialState;
  const events: UsageEvent[] = [];
  let start = 0;
  let records = 0;
  let malformedRecords = 0;
  let oversizedRecords = 0;
  while (records < MAX_RECORDS_PER_PASS) {
    const newline = bytes.indexOf(0x0a, start);
    if (newline === -1) break;
    records += 1;
    const length = newline - start;
    if (length > maxRecordBytes) {
      oversizedRecords += 1;
    } else {
      const parsed = parseLine(bytes.subarray(start, newline), parserName, state, source);
      if (parsed) {
        state = parsed.state;
        events.push(...parsed.events);
      } else {
        malformedRecords += 1;
      }
    }
    start = newline + 1;
  }
  return {
    state,
    events,
    consumedBytes: start,
    malformedRecords,
    oversizedRecords,
    hasRecordBacklog: records === MAX_RECORDS_PER_PASS && start < bytes.length,
  };
}

function parseLine(
  bytes: Buffer,
  parserName: UsageParserName,
  state: UsageParserState,
  sourceId: string,
) {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  return parseUsageRecord(parserName, value, state, { sourceId });
}

async function readGuard(handle: FileHandle, offset: number): Promise<Uint8Array> {
  const length = Math.min(64, offset);
  const tail = Buffer.allocUnsafe(length);
  if (length > 0) {
    const read = await handle.read(tail, 0, length, offset - length);
    if (read.bytesRead !== length) throw new Error('Usage source changed while it was read.');
  }
  const size = Buffer.allocUnsafe(4);
  size.writeUInt32BE(length);
  return createHash('sha512').update('droidex-usage-guard-v1\0').update(size).update(tail).digest();
}

function fileIdentity(stats: Stats, fallback: string): string {
  if (stats.ino !== 0 || stats.dev !== 0) {
    return `dev:${String(stats.dev)}:ino:${String(stats.ino)}:birth:${String(Math.trunc(stats.birthtimeMs))}`;
  }
  return `source:${fallback}:birth:${String(Math.trunc(stats.birthtimeMs))}`;
}
function sourceId(parserName: UsageParserName, path: string): string {
  return `${parserName}:${createHash('sha256').update(resolve(path)).digest('hex').slice(0, 32)}`;
}

function isUnchangedCompleteFile(
  cursor: ReturnType<UsageDatabase['cursor']>,
  stats: Stats,
  id: string,
  state: UsageParserState,
): boolean {
  return (
    cursor !== null &&
    cursor.sourceId === id &&
    cursor.fileIdentity === fileIdentity(stats, id) &&
    cursor.byteOffset === stats.size &&
    cursor.fileSize === stats.size &&
    cursor.mtimeMs === Math.trunc(stats.mtimeMs) &&
    cursor.parserName === state.parserName &&
    cursor.parserVersion === state.parserVersion &&
    !cursor.discardingOversized &&
    restoreUsageParserState(cursor.parserName, cursor.parserState) !== null
  );
}
