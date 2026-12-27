import { bridge } from './bridge';
import { newClientRef } from './commands';

// Apart from `commands` so they load with the worktree screens and the cleanup, not at startup.

export const reanchorSessionsForWorktreeRemoval = (
  fromCwd: string,
  toCwd: string,
): Promise<number> => {
  const requestId = newClientRef();
  return new Promise((resolve, reject) => {
    const timeout = globalThis.setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out while updating sessions that used this worktree.'));
    }, 10_000);
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type !== 'sessions.cwdReanchored' || event.requestId !== requestId) return;
      globalThis.clearTimeout(timeout);
      unsubscribe();
      if (event.ok) resolve(event.count);
      else reject(new Error(event.message ?? 'Could not update sessions that used this worktree.'));
    });
    if (!bridge.sendIfConnected({ type: 'sessions.reanchorCwd', requestId, fromCwd, toCwd })) {
      globalThis.clearTimeout(timeout);
      unsubscribe();
      reject(new Error('Reconnect to DROIDEX before removing a worktree.'));
    }
  });
};

export const removeUnusedTemporaryWorktree = (
  fromCwd: string,
  repositoryRoot: string,
  signal?: AbortSignal,
): Promise<'removed' | 'removedWithoutReanchor' | 'skipped' | 'failed'> => {
  if (signal?.aborted) return Promise.resolve('skipped');
  const requestId = newClientRef();
  return new Promise((resolve) => {
    const cancel = () => {
      bridge.sendIfConnected({ type: 'sessions.worktreeRemoval.cancel', requestId });
    };
    const cleanup = () => {
      globalThis.clearTimeout(timeout);
      unsubscribe();
      signal?.removeEventListener('abort', cancel);
    };
    const timeout = globalThis.setTimeout(() => {
      cleanup();
      cancel();
      resolve('failed');
    }, 20_000);
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type !== 'sessions.worktreeRemoved' || event.requestId !== requestId) return;
      cleanup();
      resolve(event.result.status);
    });
    signal?.addEventListener('abort', cancel, { once: true });
    if (
      !bridge.sendIfConnected({
        type: 'sessions.worktreeRemoval.remove',
        requestId,
        fromCwd,
        repositoryRoot,
        budgetMs: 10_000,
      })
    ) {
      cleanup();
      resolve('failed');
    }
  });
};
