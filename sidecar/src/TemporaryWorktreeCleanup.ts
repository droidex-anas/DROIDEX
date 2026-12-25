import type { WorktreeCleanupResult } from '@droidex/protocol';

interface Reservation {
  commit(): void;
  release(): void;
}

/** A temporary one DROIDEX made, or any whose work Git keeps, once the user wants it gone. */
export type RemovableWorktree = 'temporary' | 'finished';

interface Dependencies {
  reserve(cwd: string, cancel: () => void): Reservation | undefined;
  remove(
    root: string,
    cwd: string,
    commit: () => void,
    requireActive: () => void,
    which: RemovableWorktree,
  ): Promise<{ ok: boolean; reason?: string; reanchored?: boolean }>;
}

interface Removal {
  cancel(): void;
  finished: Promise<void>;
}

// Renderer checks never convey deletion authority. The final fence runs in
// the process spawning Git, with no await between committing admission and spawn.
export class TemporaryWorktreeCleanup {
  private readonly requests = new Map<string, Removal>();
  private stopped = false;

  constructor(private readonly dependencies: Dependencies) {}

  cancel(requestId: string): void {
    this.requests.get(requestId)?.cancel();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const requests = [...this.requests.values()];
    for (const request of requests) request.cancel();
    await Promise.all(requests.map((request) => request.finished));
  }

  async remove(
    requestId: string,
    cwd: string,
    root: string,
    budgetMs: number,
    which: RemovableWorktree = 'temporary',
  ): Promise<WorktreeCleanupResult> {
    if (this.stopped || this.requests.has(requestId) || budgetMs <= 0) {
      return { status: 'skipped' };
    }
    const deadline = Date.now() + Math.min(budgetMs, 10_000);
    let phase: 'checking' | 'deleting' | 'cancelled' = 'checking';
    let cancel!: () => void;
    const cancelled = new Promise<WorktreeCleanupResult>((resolve) => {
      cancel = () => {
        // Once Git has started, releasing admission early is unsafe. Git's
        // process deadline owns settlement, independently of the renderer.
        if (phase !== 'checking') return;
        phase = 'cancelled';
        reservation?.release();
        resolve({ status: 'skipped' });
      };
    });
    const reservation = this.dependencies.reserve(cwd, cancel);
    if (!reservation) return { status: 'skipped' };
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const request = { cancel, finished };
    this.requests.set(requestId, request);
    const timeout = setTimeout(cancel, Math.max(0, deadline - Date.now()));
    timeout.unref();
    const requireActive = () => {
      if (Date.now() >= deadline) cancel();
      if (phase !== 'checking' || this.stopped) {
        throw new Error('Worktree cleanup expired or was cancelled.');
      }
    };
    const run = async (): Promise<WorktreeCleanupResult> => {
      try {
        requireActive();
        const result = await this.dependencies.remove(
          root,
          cwd,
          () => {
            requireActive();
            reservation.commit();
            phase = 'deleting';
            clearTimeout(timeout);
          },
          requireActive,
          which,
        );
        if (result.ok) {
          return { status: result.reanchored === false ? 'removedWithoutReanchor' : 'removed' };
        }
        return { status: result.reason === 'unsafe' ? 'skipped' : 'failed' };
      } catch {
        return { status: phase === 'cancelled' ? 'skipped' : 'failed' };
      } finally {
        reservation.release();
      }
    };
    try {
      return await Promise.race([run(), cancelled]);
    } finally {
      clearTimeout(timeout);
      finish();
      if (this.requests.get(requestId) === request) this.requests.delete(requestId);
    }
  }
}
