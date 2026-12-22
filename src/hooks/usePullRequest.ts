import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMetadata } from '../lib/chatMetadata';
import { detectPullRequest } from '../lib/github';
import { prWatchOn, type PrWatches } from '../lib/prWatches';
import { shownPullRequest } from '../lib/shownPullRequest';
import type { PullRequest } from '../types/vcs';
import { useStoreSelector } from './useStore';

export interface PullRequestState {
  pr: PullRequest | null;
  refresh: () => void;
}

const DETECT_MS = 20000;

// Detects the PR for the session's branch (the Context panel's PR row and the
// "Create pull request" action). Each detection spawns a `gh` child process, so this
// polls only while the window is visible, and never for an open PR DROIDEX already
// watches: its watch and the chat's link keep that one current. Checks, comments,
// and conversation detail belong to the PR workspace (features/pull-requests),
// which loads and polls them while open.
export function usePullRequest(
  cwd: string,
  branch: string | null,
  { enabled, appSessionId }: { enabled: boolean; appSessionId: string | undefined },
): PullRequestState {
  const [detected, setDetected] = useState<PullRequest | null>(null);
  const metadata = useStoreSelector((state) =>
    appSessionId ? state.chatMetadata[appSessionId] : undefined,
  );
  const watches = useStoreSelector((state) => state.prWatches);
  const watched = enabled && detected ? openWatchedPr(detected, metadata, watches) : undefined;
  const isWatched = !!watched;
  const detectReq = useRef(0);
  // gh can outlive the cadence on a slow network; consecutive failures back
  // the poll off exponentially instead of re-paying full-rate failing lookups.
  const failuresRef = useRef(0);
  const backoffUntilRef = useRef(0);

  const detect = useCallback(() => {
    // Bump first so any in-flight detection from a prior cwd/branch (or before
    // it was disabled) can no longer resolve and restore a stale PR.
    const id = ++detectReq.current;
    if (!enabled || !cwd) {
      setDetected(null);
      return;
    }
    void detectPullRequest(cwd, branch ?? undefined).then((res) => {
      if (res.ok) {
        failuresRef.current = 0;
        backoffUntilRef.current = 0;
      } else {
        failuresRef.current += 1;
        backoffUntilRef.current = Date.now() + DETECT_MS * 2 ** Math.min(failuresRef.current, 4);
      }
      if (id !== detectReq.current) return;
      // A failed lookup (gh hiccup, network) keeps the last-known PR; only an
      // authoritative answer may replace or clear it. Keep the previous object
      // when the payload is unchanged so consumers aren't re-rendered on every
      // detection cycle.
      if (res.ok) {
        setDetected((prev) =>
          prev && res.pr && JSON.stringify(prev) === JSON.stringify(res.pr) ? prev : res.pr,
        );
      }
    });
  }, [enabled, cwd, branch]);

  // Drop the previous session's PR the moment cwd/branch changes so the panel
  // never shows or acts on a stale PR while the new detection is in flight.
  useEffect(() => {
    detectReq.current++;
    setDetected(null);
  }, [cwd, branch]);

  useEffect(() => {
    if (isWatched) return;
    detect();
    if (!enabled) return;
    const tick = () => {
      if (document.hidden || Date.now() < backoffUntilRef.current) return;
      detect();
    };
    const interval = window.setInterval(tick, DETECT_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [detect, enabled, isWatched]);

  return { pr: watched ?? detected, refresh: detect };
}

/** The pull request as the chat's card shows it, while it is watched and open. */
function openWatchedPr(
  pr: PullRequest,
  metadata: ChatMetadata | undefined,
  watches: PrWatches,
): PullRequest | undefined {
  if (!prWatchOn(watches, pr.url)) return undefined;
  const { state, isDraft, title = pr.title, checks } = shownPullRequest(pr.url, metadata, watches);
  return state?.toLowerCase() === 'open' ? { ...pr, state, isDraft, title, checks } : undefined;
}
