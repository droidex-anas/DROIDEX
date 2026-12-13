import { useCallback, useEffect, useRef, useState } from 'react';
import { bridge } from '../../lib/bridge';
import type { LibrarySnapshot } from '@droidex/protocol';
import {
  buildLibraryObjectUrl,
  clearCachedBridgeHttpInfo,
  fetchLibrarySnapshot,
  loadBridgeHttpInfo,
} from './libraryClient';

const CHANGE_COALESCE_MS = 180;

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
  const [snapshot, setSnapshotState] = useState<LibrarySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [httpInfo, setHttpInfo] = useState<{ port: number; token: string } | null>(null);
  const requestSeq = useRef(0);
  const lastDirectSetAt = useRef(0);

  const setSnapshot = useCallback((next: LibrarySnapshot) => {
    lastDirectSetAt.current = Date.now();
    setSnapshotState(next);
  }, []);

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const next = await fetchLibrarySnapshot();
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

  useEffect(() => {
    let active = true;
    setLoading(true);
    void refresh();
    void loadBridgeHttpInfo()
      .then((info) => {
        if (active) setHttpInfo(info);
      })
      .catch(() => {
        /* desktop bridge unavailable */
      });

    let changeTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
    const unsubscribeEvents = bridge.subscribe((event) => {
      if (event.type !== 'library.changed') return;
      if (changeTimer) globalThis.clearTimeout(changeTimer);
      changeTimer = globalThis.setTimeout(() => {
        changeTimer = null;
        // Skip the echo from a mutation that just returned a fresh snapshot directly.
        if (Date.now() - lastDirectSetAt.current < CHANGE_COALESCE_MS * 2) return;
        void refresh();
      }, CHANGE_COALESCE_MS);
    });
    const unsubscribeReplaced = bridge.subscribeRuntimeReplaced(() => {
      clearCachedBridgeHttpInfo();
      void loadBridgeHttpInfo()
        .then((info) => {
          if (active) setHttpInfo(info);
        })
        .catch(() => {
          /* ignore */
        });
      void refresh();
    });
    return () => {
      active = false;
      if (changeTimer) globalThis.clearTimeout(changeTimer);
      unsubscribeEvents();
      unsubscribeReplaced();
    };
  }, [refresh]);

  const objectUrl = useCallback(
    (artifactId: string, options?: { version?: number; download?: boolean }) => {
      if (!httpInfo) return null;
      return buildLibraryObjectUrl(httpInfo, artifactId, options);
    },
    [httpInfo],
  );

  return { snapshot, loading, error, refresh, setSnapshot, objectUrl };
}
