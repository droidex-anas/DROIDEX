import type { Stats } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { HARNESSES } from '@droidex/protocol';
import { dateMs, numberValue, objectValue, stringValue } from '../values.js';
import type { OpaqueUsageSourceStore } from './UsageSourceContract.js';
import { count } from './tokenCounts.js';
import type { UsageEvent } from './types.js';
import { MAX_BATCH_EVENTS } from './UsageValidation.js';

const ADAPTER = { adapterName: 'grok-turns', adapterVersion: 1 };
const MAX_FILE_BYTES = 16 * 1024 * 1024;

/**
 * Reads the usage Grok keeps of one session, a file it writes again after every
 * turn. A finished turn never changes, so its id is what keeps it from counting twice.
 */
export async function ingestGrokUsageFile(
  path: string,
  { size, mtimeMs }: Stats,
  database: OpaqueUsageSourceStore,
) {
  const expected = database.usageSourceCursor(path, ADAPTER.adapterName);
  const state = JSON.stringify({ size, mtimeMs });
  if (expected?.state === state) return null;
  const outcome = {
    insertedEvents: 0,
    malformedRecords: 0,
    oversizedRecords: 0,
    deferred: false,
    continueNow: false,
  };
  if (size > MAX_FILE_BYTES) return { ...outcome, oversizedRecords: 1 };
  const usage = await readJson(path);
  // Caught in the middle of a write, it is read again on the change that ends it.
  if (!usage) return { ...outcome, malformedRecords: 1 };
  const folder = dirname(path);
  const sessionId = stringValue(usage.sessionId) ?? basename(folder);
  const sourceId = `grok:${sessionId}`;
  const meta = await readJson(join(folder, 'meta.json'));
  const session = {
    harnessId: 'grok',
    harnessDisplayName: HARNESSES.grok.name,
    sourceId,
    sessionId,
    project: Array.isArray(meta?.workspacePaths)
      ? (stringValue(meta.workspacePaths[0]) ?? null)
      : null,
    sessionStartedAtMs: numberValue(meta?.createdAtMs) ?? null,
    serviceTier: null,
    providerCostMicrousd: null,
    estimatedCostMicrousd: null,
    pricingVersion: null,
  };
  const events = (Array.isArray(usage.turns) ? usage.turns : []).flatMap((turn: unknown) =>
    turnEvents(turn, session),
  );
  let cursor = expected;
  do {
    const batch = events.splice(0, MAX_BATCH_EVENTS);
    const written = database.ingestUsageSource({
      expectedCursor: cursor,
      // Only the last batch marks the file as read.
      nextCursor: { sourcePath: path, sourceId, ...ADAPTER, state: events.length ? '{}' : state },
      reset: false,
      events: batch,
    });
    cursor = written.cursor;
    outcome.insertedEvents += written.insertedEvents;
  } while (events.length > 0);
  return outcome;
}

type SessionFields = Pick<
  UsageEvent,
  | 'harnessId'
  | 'harnessDisplayName'
  | 'sourceId'
  | 'sessionId'
  | 'project'
  | 'sessionStartedAtMs'
  | 'serviceTier'
  | 'providerCostMicrousd'
  | 'estimatedCostMicrousd'
  | 'pricingVersion'
>;

function turnEvents(value: unknown, session: SessionFields): UsageEvent[] {
  const turn = objectValue(value);
  const id = stringValue(turn?.turnId) ?? numberValue(turn?.turnNumber)?.toString();
  const tsMs = dateMs(stringValue(turn?.endedAt));
  if (!turn || !id || !tsMs) return [];
  const byModel = Object.entries(objectValue(turn.modelUsage) ?? {});
  const parts = byModel.length > 0 ? byModel : [[stringValue(turn.primaryModelId), turn] as const];
  return parts.flatMap(([model, part]) => {
    const counts = objectValue(part);
    // A turn Grok refused is listed with nothing used.
    if (!counts?.inputTokens && !counts?.outputTokens) return [];
    return {
      ...session,
      dedupeKey: `${session.sourceId}:${id}:${model ?? ''}`,
      tsMs,
      model: model ?? null,
      inputTokens: count(counts.inputTokens),
      outputTokens: count(counts.outputTokens),
      cacheWriteTokens: count(counts.cacheCreationTokens),
      cacheReadTokens: count(counts.cachedReadTokens),
      reasoningTokens: count(counts.reasoningTokens),
    };
  });
}

/** Undefined for a file that is missing or is not a whole JSON object. */
async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  const text = await readFile(path, 'utf8').catch(() => '');
  try {
    return objectValue(JSON.parse(text));
  } catch {
    return undefined;
  }
}
