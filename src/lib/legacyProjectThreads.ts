import { organizeChat } from './commands';
import { getLocalStorage } from './localStorage';

// A profile that ran the Projects beta has the ids of the chats it ran as
// threads under this key. Those chats are archived once, so they leave the chat
// list but stay restorable from Archived. Delete this two releases after it ships.
const LEGACY_THREAD_IDS_KEY = 'droid-project-thread-ids-v1';

/** Asks the sidecar to archive the beta's thread chats, once. */
export function archiveLegacyProjectThreads(): void {
  const storage = getLocalStorage();
  const stored = storage?.getItem(LEGACY_THREAD_IDS_KEY);
  if (!storage || stored == null) return;
  for (const id of threadIds(stored)) organizeChat(id, { kind: 'archive' });
  storage.removeItem(LEGACY_THREAD_IDS_KEY);
}

function threadIds(stored: string): string[] {
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
