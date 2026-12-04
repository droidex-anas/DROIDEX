import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

import type { PersistenceRecovery } from '@droidex/protocol';
import { isRecordedProcessAlive } from './processes/isProcessAlive.js';

const MARKER_NAME = 'history-unflushed.marker';

export function persistenceDirtyMarkerPath(userDataDir: string): string {
  return join(userDataDir, MARKER_NAME);
}

const CLEAN_DELAY_MS = 250;

interface CleanTimerOptions {
  cleanDelayMs?: number;
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
}

export class PersistenceDirtyMarker {
  private dirty = false;
  private previous: PersistenceRecovery;
  private cleanTimer: ReturnType<typeof setTimeout> | null = null;
  private markerOwned = false;
  private markerGeneration: string | null = null;
  private readonly cleanDelayMs: number;
  private readonly schedule: NonNullable<CleanTimerOptions['schedule']>;
  private readonly cancel: NonNullable<CleanTimerOptions['cancel']>;

  constructor(
    private readonly filePath: string,
    private readonly processId = process.pid,
    private readonly isAlive: (
      processId: number,
      recordedAtMs: number,
    ) => boolean = isRecordedProcessAlive,
    options: CleanTimerOptions = {},
  ) {
    this.previous = readPreviousUnflushedWork(filePath, processId, isAlive);
    this.cleanDelayMs = options.cleanDelayMs ?? CLEAN_DELAY_MS;
    this.schedule =
      options.schedule ??
      ((callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        timer.unref();
        return timer;
      });
    this.cancel = options.cancel ?? clearTimeout;
  }

  recovery(): PersistenceRecovery {
    return { ...this.previous };
  }

  markDirty(): void {
    if (this.dirty) return;
    this.cancelCleanTimer();
    if (!this.markerOwned) {
      const generation = randomUUID();
      writeMarker(this.filePath, this.processId, generation);
      this.markerOwned = true;
      this.markerGeneration = generation;
    }
    this.dirty = true;
  }

  markClean(): void {
    this.dirty = false;
    this.previous = { durable: true, hadUnflushedWork: false };
    this.cancelCleanTimer();
    this.cleanTimer = this.schedule(() => {
      this.cleanTimer = null;
      if (!this.dirty) this.removeOwnedMarker();
    }, this.cleanDelayMs);
  }

  settleClean(): void {
    this.cancelCleanTimer();
    if (!this.dirty) this.removeOwnedMarker();
  }

  private removeOwnedMarker(): void {
    if (!this.markerOwned) return;
    const current = readMarker(this.filePath);
    if (current?.processId === this.processId && current.generation === this.markerGeneration)
      removeMarker(this.filePath);
    this.markerOwned = false;
    this.markerGeneration = null;
  }

  private cancelCleanTimer(): void {
    if (!this.cleanTimer) return;
    this.cancel(this.cleanTimer);
    this.cleanTimer = null;
  }
}

function readPreviousUnflushedWork(
  filePath: string,
  currentProcessId: number,
  isAlive: (processId: number, recordedAtMs: number) => boolean,
): PersistenceRecovery {
  const parsed = readMarker(filePath);
  if (!parsed) return { durable: true, hadUnflushedWork: false };
  if (parsed.processId === currentProcessId) {
    return { durable: false, hadUnflushedWork: true };
  }
  if (isAlive(parsed.processId, parsed.writtenAtMs)) {
    return {
      durable: false,
      hadUnflushedWork: true,
      message: 'History durability is owned by another live sidecar process.',
    };
  }
  return {
    durable: false,
    hadUnflushedWork: true,
    message:
      'The previous agent runtime exited with unflushed history. Restored sessions use the last durable snapshot; in-flight work was not written.',
  };
}

function readMarker(
  filePath: string,
): { processId: number; writtenAtMs: number; generation?: string } | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || !('processId' in parsed)) return null;
    const processId = parsed.processId;
    if (typeof processId !== 'number' || !Number.isSafeInteger(processId) || processId <= 0) {
      return null;
    }
    const generation = 'generation' in parsed ? parsed.generation : undefined;
    return {
      processId,
      writtenAtMs: statSync(filePath).mtimeMs,
      ...(typeof generation === 'string' ? { generation } : {}),
    };
  } catch {
    return { processId: 0, writtenAtMs: 0 };
  }
}

function writeMarker(filePath: string, processId: number, generation: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${String(processId)}.tmp`;
  writeFileSync(temporary, JSON.stringify({ processId, generation }));
  renameSync(temporary, filePath);
}

function removeMarker(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
