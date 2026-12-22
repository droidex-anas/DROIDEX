import { useEffect } from 'react';
import { isDesktop } from '../lib/desktop';
import { useStoreApi } from './useStore';

/** Deletes empty temporary worktrees while the app runs. */
export function useAutomaticWorktreeCleanup(enabled: boolean): void {
  const store = useStoreApi();

  useEffect(() => {
    if (!enabled || !isDesktop()) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    // Background work, so it stays out of the first-frame bundle.
    void import('../lib/automaticWorktreeCleanup').then(
      ({ startAutomaticWorktreeCleanup }) => {
        if (!cancelled) stop = startAutomaticWorktreeCleanup(store);
      },
      (error: unknown) => {
        console.warn('Automatic worktree cleanup failed', error);
      },
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [enabled, store]);
}
