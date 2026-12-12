import { archiveChat, type ChatMetadataMap } from './chatMetadata';
import { getLocalStorage } from './localStorage';

// A profile that ran the Projects beta has the ids of the chats it ran as
// threads under this key. Those chats are archived once, so they leave the chat
// list but stay restorable from Archived. Delete this two releases after it ships.
const LEGACY_THREAD_IDS_KEY = 'droid-project-thread-ids-v1';

/** The metadata with the beta's thread chats archived, or null when nothing changed. */
export function archiveLegacyProjectThreads(
  metadata: ChatMetadataMap,
  now: number,
): ChatMetadataMap | null {
  const storage = getLocalStorage();
  const stored = storage?.getItem(LEGACY_THREAD_IDS_KEY);
  if (!storage || stored == null) return null;
  let archived = metadata;
  for (const id of threadIds(stored)) archived = archiveChat(archived, id, now) ?? archived;
  storage.removeItem(LEGACY_THREAD_IDS_KEY);
  return archived === metadata ? null : archived;
}

function threadIds(stored: string): string[] {
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
