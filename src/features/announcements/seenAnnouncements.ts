import { getLocalStorage } from '../../lib/localStorage';

// Named for the sidebar cards announcements used to be, so one that was closed
// there stays closed.
const SEEN_KEY_PREFIX = 'droid-sidebar-card-seen:';

export function wasSeen(id: string): boolean {
  try {
    return getLocalStorage()?.getItem(SEEN_KEY_PREFIX + id) === '1';
  } catch {
    // Storage unavailable: stay quiet rather than nag on every launch.
    return true;
  }
}

export function rememberSeen(id: string): void {
  try {
    getLocalStorage()?.setItem(SEEN_KEY_PREFIX + id, '1');
  } catch {
    // Storage is full or denied: it shows again next launch.
  }
}
