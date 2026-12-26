import { useCallback, useEffect, useRef, useState } from 'react';
import type { DroidexApi } from '../../lib/desktopContract';
import type { ProfileUsageSnapshot } from './profileShare';

// While the history is read the page shows its progress; once it is read, new
// chats show up within a minute. A hidden window asks for nothing.
const INDEXING_POLL_MS = 5_000;
const READY_POLL_MS = 60_000;

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : 'Could not read local usage.';
}

function isHidden() {
  return document.visibilityState === 'hidden';
}

/** The local usage ledger, kept live while the profile is open and in view. */
export function useProfileUsage() {
  const [usage, setUsage] = useState<ProfileUsageSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const reads = useRef({ started: 0, applied: 0 });

  // The poll and a manual refresh can be in flight together, and either may
  // answer first, so a reply never replaces one from a newer read.
  const readUsage = useCallback(async (desktop: DroidexApi) => {
    const read = ++reads.current.started;
    const snapshot = await desktop.getProfileUsage();
    if (read < reads.current.applied) return snapshot;
    reads.current.applied = read;
    // An unchanged ledger keeps its object, so the page does not render again.
    setUsage((current) =>
      current && JSON.stringify(current) === JSON.stringify(snapshot) ? current : snapshot,
    );
    setError('');
    return snapshot;
  }, []);

  // The sidecar does not push ledger changes to the renderer, so the page
  // asks again: indexing progress and new chats show up without a refresh.
  useEffect(() => {
    const desktop = window.droidex;
    if (!desktop) {
      setLoading(false);
      setError('Local usage is available in the desktop app.');
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    let firstRead = true;
    let interval = INDEXING_POLL_MS;
    const poll = async () => {
      timer = undefined;
      polling = true;
      try {
        const snapshot = await readUsage(desktop);
        interval = snapshot.sync.status === 'indexing' ? INDEXING_POLL_MS : READY_POLL_MS;
      } catch (cause) {
        // Later failures are usually transient; a manual refresh surfaces persistent ones.
        if (active && firstRead) setError(errorMessage(cause));
      }
      polling = false;
      if (!active) return;
      if (firstRead) setLoading(false);
      firstRead = false;
      if (!isHidden()) timer = setTimeout(() => void poll(), interval);
    };
    // Coming back into view reads at once, so the numbers are never a minute old.
    const onVisibility = () => {
      if (isHidden()) {
        clearTimeout(timer);
        timer = undefined;
      } else if (!polling && timer === undefined) {
        void poll();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [readUsage]);

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      if (!window.droidex) throw new Error('Local usage is available in the desktop app.');
      await readUsage(window.droidex);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  };

  return { usage, loading, error, refresh };
}
