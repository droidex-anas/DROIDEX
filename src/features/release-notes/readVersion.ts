import { useEffect, useSyncExternalStore } from 'react';
import { getLocalStorage } from '../../lib/localStorage';
import { wasSeen } from '../announcements/seenAnnouncements';

const READ_KEY = 'droid-release-notes-read';

let readVersion = getLocalStorage()?.getItem(READ_KEY) ?? null;
// Nothing is new to someone who just installed the app. The Bot introduces
// itself on that launch, so this is read before it does.
const isFirstLaunch = readVersion === null && !wasSeen('bot-welcome');
const listeners = new Set<() => void>();

export function markReleaseNotesRead(version: string): void {
  readVersion = version;
  try {
    getLocalStorage()?.setItem(READ_KEY, version);
  } catch {
    // Storage is full or denied: the notes are offered again next launch.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether the app was updated to `version` and its notes were not opened yet. */
export function useHasUnreadReleaseNotes(version: string | undefined): boolean {
  const read = useSyncExternalStore(subscribe, () => readVersion);
  useEffect(() => {
    if (isFirstLaunch && version) markReleaseNotesRead(version);
  }, [version]);
  return version !== undefined && !isFirstLaunch && read !== version;
}
