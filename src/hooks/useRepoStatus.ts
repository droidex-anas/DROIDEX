import { useEffect, useRef, useState } from 'react';
import { getRepoStatus } from '../lib/desktop';
import type { RepoStatus } from '../lib/repoEnvironment';
import { stable } from '../lib/stable';
import { startFocusedPoll, useDocumentVisible } from './useDocumentVisible';

export function useRepoStatus(cwd: string): RepoStatus | null | undefined {
  const visible = useDocumentVisible();
  const [status, setStatus] = useState<RepoStatus | null | undefined>(undefined);
  const statusCwdRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    const refresh = () => {
      // A full untracked-files scan on a large repo can outlive the cadence;
      // skip the tick rather than stacking another scan behind it.
      if (inFlight) return;
      inFlight = true;
      void getRepoStatus(cwd)
        .then((next) => {
          if (!cancelled) setStatus((previous) => stable(previous, next));
        })
        .finally(() => {
          inFlight = false;
        });
    };

    if (statusCwdRef.current !== cwd) {
      statusCwdRef.current = cwd;
      setStatus(undefined);
    }
    if (!cwd) {
      setStatus(null);
      return;
    }
    if (!visible) return;
    refresh();
    const stopPoll = startFocusedPoll(5000, 4, refresh, false);
    return () => {
      cancelled = true;
      stopPoll();
    };
  }, [cwd, visible]);

  return status;
}
