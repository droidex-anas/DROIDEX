import type { SuggestedTask } from '@droidex/protocol';
import { getLocalStorage } from '../../lib/localStorage';

/** By the folder a new chat starts in. */
export type SuggestedTasksByFolder = Partial<Record<string, SuggestedTask[]>>;

// A change to what a task holds needs a new key.
const STORAGE_KEY = 'droid-suggested-tasks-v1';

/** What was found last time, so a launch shows it before the sidecar has started. */
export function loadSuggestedTasks(): SuggestedTasksByFolder {
  try {
    const stored: unknown = JSON.parse(getLocalStorage()?.getItem(STORAGE_KEY) ?? '{}');
    return typeof stored === 'object' ? { ...stored } : {};
  } catch {
    return {};
  }
}

export function saveSuggestedTasks(tasks: SuggestedTasksByFolder): void {
  try {
    getLocalStorage()?.setItem(STORAGE_KEY, JSON.stringify(tasks));
  } catch {
    // Without storage the rows only come a moment later.
  }
}
