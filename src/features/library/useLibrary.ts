import { useCallback, useEffect, useRef, useState } from 'react';
import type { LibrarySnapshot } from '@droidex/protocol';
import {
  buildLibraryObjectUrl,
  fetchLibrarySnapshot,
  getCachedBridgeHttpInfo,
  getCachedLibrarySnapshot,
  isLibrarySnapshotStale,
  loadBridgeHttpInfo,
  setCachedLibrarySnapshot,
  subscribeBridgeHttpInfo,
  subscribeLibrarySnapshot,
  type BridgeHttpInfo,
} from './libraryClient';

interface UseLibraryResult {
  snapshot: LibrarySnapshot | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  setSnapshot: (next: LibrarySnapshot) => void;
  objectUrl: (
    artifactId: string,
    options?: { version?: number; download?: boolean },
  ) => string | null;
}

export function useLibrary(): UseLibraryResult {
  const [snapshot, setSnapshotState] = useState<LibrarySnapshot | null>(getCachedLibrarySnapshot);
  const [loading, setLoading] = useState<boolean>(() => getCachedLibrarySnapshot() === null);
  const [error, setError] = useState<string | null>(null);
  const [httpInfo, setHttpInfo] = useState<BridgeHttpInfo | null>(getCachedBridgeHttpInfo);
  const requestSeq = useRef(0);

  const setSnapshot = useCallback((next: LibrarySnapshot) => {
    requestSeq.current += 1;
    setCachedLibrarySnapshot(next);
    setSnapshotState(next);
    setLoading(false);
    setError(null);
  }, []);

  const loadSnapshot = useCallback(async (force: boolean) => {
    const seq = ++requestSeq.current;
    try {
      const next = await fetchLibrarySnapshot(force ? { force: true } : undefined);
      if (seq !== requestSeq.current) return;
      setSnapshotState(next);
      setError(null);
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      setError(cause instanceof Error ? cause.message : 'Could not load Library.');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  const refresh = useCallback(() => loadSnapshot(true), [loadSnapshot]);

  useEffect(() => {
    const unsubscribeSnapshot = subscribeLibrarySnapshot(
      (next) => {
        requestSeq.current += 1;
        setSnapshotState(next);
        if (next !== null) {
          setLoading(false);
          setError(null);
        } else {
          setLoading(true);
          setError(null);
          void loadSnapshot(false);
        }
      },
      (cause) => {
        setError(cause.message || 'Could not load Library.');
      },
    );
    const unsubscribeHttpInfo = subscribeBridgeHttpInfo((info) => {
      setHttpInfo(info);
    });

    const cached = getCachedLibrarySnapshot();
    if (cached !== null) {
      setSnapshotState(cached);
      setLoading(false);
    }
    if (isLibrarySnapshotStale()) {
      void loadSnapshot(false);
    }
    const cachedInfo = getCachedBridgeHttpInfo();
    if (cachedInfo) {
      setHttpInfo(cachedInfo);
    } else {
      void loadBridgeHttpInfo().catch(() => {
        /* desktop bridge unavailable */
      });
    }

    return () => {
      unsubscribeSnapshot();
      unsubscribeHttpInfo();
    };
  }, [loadSnapshot]);

  const objectUrl = useCallback(
    (artifactId: string, options?: { version?: number; download?: boolean }) => {
      if (!httpInfo) return null;
      return buildLibraryObjectUrl(httpInfo, artifactId, options);
    },
    [httpInfo],
  );

  return { snapshot, loading, error, refresh, setSnapshot, objectUrl };
}
