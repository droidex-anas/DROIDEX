const AUTOMATIC_CLEANUP_STORAGE_KEY = 'droid-worktree-automatic-cleanup-v1';
export const AUTOMATIC_CLEANUP_PREFERENCE_CHANGED = 'droid-worktree-automatic-cleanup-changed';

function localStorageOrUndefined(): Storage | undefined {
  return typeof window === 'undefined' ? undefined : window.localStorage;
}

// Temporary means disposable by default. The setting is an opt-out for users
// who keep even clean detached checkouts around for inspection or reuse.
export function automaticWorktreeCleanupEnabled(): boolean {
  try {
    return localStorageOrUndefined()?.getItem(AUTOMATIC_CLEANUP_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setAutomaticWorktreeCleanupEnabled(enabled: boolean): void {
  try {
    localStorageOrUndefined()?.setItem(AUTOMATIC_CLEANUP_STORAGE_KEY, enabled ? 'on' : 'off');
    window.dispatchEvent(new Event(AUTOMATIC_CLEANUP_PREFERENCE_CHANGED));
  } catch {
    // A full or unavailable localStorage must not break the settings surface.
  }
}
