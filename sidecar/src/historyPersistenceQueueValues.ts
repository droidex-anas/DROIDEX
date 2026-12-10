import type { PersistedChildSession } from './history.js';
import type { HistoryPersistenceClient } from './HistoryWorkerClient.js';
import type {
  HistoryPersistenceBatch,
  HistoryPersistenceResult,
} from './historyPersistenceProtocol.js';
import type { PersistenceRecovery, SessionSummary } from '@droidex/protocol';

export const MAX_PERSISTENCE_BATCH_ROWS = 512;
export const MAX_PERSISTENCE_BATCH_BYTES = 512 * 1024;
export const MAX_PERSISTENCE_QUEUE_ROWS = 50_000;
export const MAX_PERSISTENCE_QUEUE_BYTES = 64 * 1024 * 1024;

export class HistoryPersistenceBackpressureError extends Error {
  constructor(entries: number, bytes: number) {
    super(
      `History persistence queue exceeded its bounded capacity (${String(entries)} entries, ${String(bytes)} bytes).`,
    );
    this.name = 'HistoryPersistenceBackpressureError';
  }
}

export interface InFlightPersistenceBatch {
  batch: HistoryPersistenceBatch;
  settled: Promise<void>;
  minimumSequence: number;
}

interface PersistenceDirtyMarkerPort {
  markDirty(): void;
  markClean(): void;
  settleClean?(): void;
  recovery?(): PersistenceRecovery;
}

export interface HistoryPersistenceQueueOptions {
  dbPath: string;
  client?: HistoryPersistenceClient;
  flushDelayMs?: number;
  retryDelayMs?: number;
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
  onCommitted?: (batch: HistoryPersistenceBatch, result: HistoryPersistenceResult) => void;
  onFailure?: (error: Error) => void;
  onRecovered?: () => void;
  dirtyMarker?: PersistenceDirtyMarkerPort;
}

export function persistenceChildKey(parentAppSessionId: string, childSessionId: string): string {
  return JSON.stringify([parentAppSessionId, childSessionId]);
}

export function persistenceChildKeyPrefix(parentAppSessionId: string): string {
  return `${JSON.stringify([parentAppSessionId]).slice(0, -1)},`;
}

export function estimatePersistedEventMetadataBytes(value: {
  id: string;
  sourceSessionId: string;
  appSessionId: string;
  kind: string;
  ts: number;
}): number {
  return (
    128 +
    jsonStringContentBytes(value.id) +
    jsonStringContentBytes(value.sourceSessionId) +
    jsonStringContentBytes(value.appSessionId) +
    jsonStringContentBytes(value.kind) +
    jsonNumberBytes(value.ts)
  );
}

function jsonNumberBytes(value: number): number {
  return Number.isFinite(value) ? String(value).length : 4;
}

function jsonStringContentBytes(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x80) {
      bytes += jsonAsciiBytes(code);
      continue;
    }
    if (isHighSurrogate(code) && isLowSurrogate(value.charCodeAt(index + 1))) {
      bytes += 4;
      index += 1;
      continue;
    }
    bytes += jsonNonAsciiBytes(code);
  }
  return bytes;
}

function jsonAsciiBytes(code: number): number {
  if (code < 0x20) return jsonControlBytes(code);
  if (code === 0x22 || code === 0x5c) return 2;
  return 1;
}

function jsonControlBytes(code: number): number {
  if (code === 0x08 || code === 0x0c || code === 0x0a || code === 0x0d || code === 0x09) return 2;
  return 6;
}

function jsonNonAsciiBytes(code: number): number {
  if (isHighSurrogate(code) || isLowSurrogate(code)) return 6;
  if (code < 0x800) return 2;
  return 3;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code < 0xdc00;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code < 0xe000;
}

export function estimatePersistenceValueBytes(value: unknown, fallbackBytes: number): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8') + 64;
  } catch {
    return fallbackBytes;
  }
}

export function copyPersistenceSummary(summary: SessionSummary): SessionSummary {
  return {
    ...summary,
    ...(summary.compactedFromProviderSessionIds
      ? { compactedFromProviderSessionIds: [...summary.compactedFromProviderSessionIds] }
      : {}),
    features: summary.features.map((feature) => ({
      ...feature,
      preconditions: [...feature.preconditions],
      expectedBehavior: [...feature.expectedBehavior],
      verificationSteps: [...feature.verificationSteps],
      ...(feature.fulfills ? { fulfills: [...feature.fulfills] } : {}),
    })),
  };
}

export function copyPersistenceChild(child: PersistedChildSession): PersistedChildSession {
  return {
    ...child,
    ...(child.previousProviderSessionIds
      ? { previousProviderSessionIds: [...child.previousProviderSessionIds] }
      : {}),
    ...(child.spawnLink ? { spawnLink: { ...child.spawnLink } } : {}),
  };
}
