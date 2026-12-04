import type { UsageWorkerClient } from './UsageWorkerClient.js';

const BATCH_SIZE = 1_000;
export const MAX_PENDING_USAGE_SESSION_IDS = 10_000;

type UsageSessionRecorder = Pick<UsageWorkerClient, 'recordDroidexSessions' | 'hasFailed'>;

/** Best-effort analytics session ids: idle-cheap before first use, bounded if the ledger dies. */
export class UsageSessionQueue {
  private readonly pending = new Set<string>();
  private tail: Promise<void> = Promise.resolve();
  private flushRequested = false;
  private overflowReported = false;

  constructor(
    private readonly usage: UsageSessionRecorder,
    private readonly onError: (error: unknown) => void,
  ) {}

  queue(ids: readonly string[], flush = false): Promise<void> {
    if (this.usage.hasFailed) {
      this.pending.clear();
      return Promise.resolve();
    }
    for (const id of ids) this.add(id);
    this.flushRequested ||= flush;
    if (!this.flushRequested) return Promise.resolve();
    const operation = this.tail
      .catch(() => undefined)
      .then(async () => {
        while (this.pending.size > 0) {
          if (this.usage.hasFailed) {
            this.pending.clear();
            return;
          }
          const batch: string[] = [];
          for (const id of this.pending) {
            batch.push(id);
            if (batch.length === BATCH_SIZE) break;
          }
          await this.usage.recordDroidexSessions(batch);
          for (const id of batch) this.pending.delete(id);
        }
      });
    this.tail = operation.catch(() => undefined);
    void operation.catch((error: unknown) => {
      if (this.usage.hasFailed) this.pending.clear();
      this.onError(error);
    });
    return operation;
  }

  private add(id: string): void {
    if (this.pending.has(id)) return;
    if (this.pending.size >= MAX_PENDING_USAGE_SESSION_IDS) {
      const oldest = this.pending.values().next().value;
      if (oldest !== undefined) this.pending.delete(oldest);
      if (!this.overflowReported) {
        this.overflowReported = true;
        console.error('DROIDEX session ledger backlog is full; dropping oldest analytics ids.');
      }
    }
    this.pending.add(id);
  }
}
