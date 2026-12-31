import type { ChatExecutionMode } from './chatWorkspace';
import { getLocalStorage } from './localStorage';

const DEFAULT_EXECUTION_MODE_STORAGE_KEY = 'droid-default-worktree-mode-v1';
const FIRST_RUN_DEFAULT_EXECUTION_MODE: ChatExecutionMode = 'local';

function normalizeChatExecutionMode(value: unknown): ChatExecutionMode | undefined {
  if (value === 'worktree' || value === 'persistent-worktree' || value === 'local') {
    return value;
  }
  return undefined;
}

export function defaultChatExecutionMode(): ChatExecutionMode {
  try {
    return (
      normalizeChatExecutionMode(getLocalStorage()?.getItem(DEFAULT_EXECUTION_MODE_STORAGE_KEY)) ??
      FIRST_RUN_DEFAULT_EXECUTION_MODE
    );
  } catch {
    return FIRST_RUN_DEFAULT_EXECUTION_MODE;
  }
}

export function defaultExecutionModeForCwd(cwd: string): ChatExecutionMode {
  return cwd ? defaultChatExecutionMode() : 'local';
}

export function setDefaultChatExecutionMode(mode: ChatExecutionMode): void {
  try {
    getLocalStorage()?.setItem(DEFAULT_EXECUTION_MODE_STORAGE_KEY, mode);
  } catch {
    // A full or unavailable localStorage must not break the settings surface.
  }
}
