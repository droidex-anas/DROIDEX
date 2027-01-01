import type { ChatExecutionMode } from './chatWorkspace';
import { getLocalStorage } from './localStorage';

const DEFAULT_EXECUTION_MODE_STORAGE_KEY = 'droid-default-worktree-mode-v1';

export function defaultChatExecutionMode(): ChatExecutionMode {
  try {
    const value = getLocalStorage()?.getItem(DEFAULT_EXECUTION_MODE_STORAGE_KEY);
    return value === 'local' || value === 'persistent-worktree' ? value : 'worktree';
  } catch {
    return 'worktree';
  }
}

export function defaultExecutionModeForCwd(cwd: string): ChatExecutionMode {
  return cwd ? defaultChatExecutionMode() : 'local';
}

export function setDefaultChatExecutionMode(mode: ChatExecutionMode): boolean {
  try {
    const storage = getLocalStorage();
    if (!storage) return false;
    storage.setItem(DEFAULT_EXECUTION_MODE_STORAGE_KEY, mode);
    return true;
  } catch {
    // A full or unavailable localStorage must not break the settings surface.
    return false;
  }
}
