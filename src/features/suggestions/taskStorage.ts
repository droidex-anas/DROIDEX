import type { SuggestedTask } from '@droidex/protocol';
import { getLocalStorage } from '../../lib/localStorage';

/** This window's copy of what the sidecar found. */
export interface FoundTasks {
  /** Which `tasksForgottenAt` it was found under. Under another one it no longer holds. */
  forgottenAt: number;
  /** By the folder a new chat starts in. */
  byFolder: Partial<Record<string, SuggestedTask[]>>;
}

// A change to what is stored needs a new key.
const STORAGE_KEY = 'droid-found-tasks-v1';

/** What was found last time, so a launch shows it before the sidecar has started. */
export function loadFoundTasks(): FoundTasks {
  try {
    const stored = JSON.parse(
      getLocalStorage()?.getItem(STORAGE_KEY) ?? 'null',
    ) as Partial<FoundTasks> | null;
    if (stored?.byFolder)
      return { forgottenAt: stored.forgottenAt ?? 0, byFolder: stored.byFolder };
  } catch {
    // Unreadable is the same as not found yet.
  }
  return { forgottenAt: 0, byFolder: {} };
}

export function saveFoundTasks(tasks: FoundTasks): void {
  try {
    getLocalStorage()?.setItem(STORAGE_KEY, JSON.stringify(tasks));
  } catch {
    // Without storage the rows only come a moment later.
  }
}
