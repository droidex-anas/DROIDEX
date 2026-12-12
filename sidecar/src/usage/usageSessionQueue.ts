import type { UsageWorkerClient } from './UsageWorkerClient.js';

const BATCH_SIZE = 1_000;
const FLUSH_THRESHOLD = 10_000;

type UsageSessionRecorder = Pick<
  UsageWorkerClient,
  'recordDroidexSessions' | 'hasFailed' | 'started'
>;

/** Best-effort analytics session ids: idle-cheap before first use, flushed once the backlog is large. */
export class UsageSessionQueue {
  private readonly pending = new Set<string>();
  private tail: Promise<void> = Promise.resolve();
  private flushRequested = false;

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
    this.flushRequested ||= flush || this.pending.size >= FLUSH_THRESHOLD;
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
    return operation.catch((error: unknown) => {
      // Analytics are best-effort: a failed write drops that backlog rather
      // than rejecting the profile read or letting a dead ledger grow it.
      this.pending.clear();
      this.onError(error);
    });
  }

  /** Shutdown writes the backlog only into a running ledger; it never boots one for it. */
  flushIfStarted(): Promise<void> {
    return this.usage.started ? this.queue([], true) : Promise.resolve();
  }

  private add(id: string): void {
    this.pending.add(id);
  }
}
